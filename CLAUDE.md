# Quattro Barbershop — Project Knowledge

Angular 20 SPA + Supabase, deployed on Vercel. Serbian-language UI. Two barbers,
public booking flow, per-barber admin panel.

Last verified against production: **2026-12-07**.

---

## 1. Environments — read this first

There are **two entirely separate Supabase projects**:

| | project ref | config file |
|---|---|---|
| dev | `fwhuipombndvqulkdcno` | `src/environments/environment.ts` |
| prod | `mwltlxtabdukhyyprdaq` | `src/environments/environment.prod.ts` |

`angular.json` swaps the file via `fileReplacements` for the `production`
configuration, and **`defaultConfiguration` for `build` is `production`**.

Consequences:

- `npm start` / `ng serve` → development config → **dev DB**
- `npm run build` / `ng build` / **any Vercel deploy** → production config → **prod DB**
- Vercel does not distinguish branches. Preview deploys also hit **prod**.

The `sb_publishable_*` (anon) keys are committed in both environment files. That is
normal for a Supabase frontend — they are designed to be public. The `sb_secret_*`
service-role key must never enter the repo; it belongs in Vercel env vars or edge
function secrets only.

**Edge functions are per-project.** A function deployed to prod does not exist in dev.
Same for function secrets.

### Tooling and environment state (2026-12-07)

- **MCP**: two user-scope servers in `~/.claude.json` (not in the repo) —
  `supabase-dev` with full access and `supabase-prod` with `--read-only` and a
  read-only token. A cold `npx` start can exceed the 30 s connect timeout; restarting
  the session fixes it. Without MCP, REST with the publishable key still works (§8).
- **Supabase CLI** is logged in on the dev machine and sees both projects. In agent mode
  it refuses hosted changes without `--yes`; ask before passing it, and double-check
  the ref — the same command deploys to prod.
- **Free-plan hibernation**: a project unused for 7 days is paused. Requests then fail
  with a Cloudflare **526** from `hibernation-pool-*.supabase.com`, and it does not wake
  on its own — restore it in the Dashboard. Dev hits this regularly.
- **Two mail paths.** Supabase auth mails (sign-up confirmation, password reset) go
  through the project's SMTP. `send-email` calls the Resend HTTP API directly and
  ignores SMTP. Prod SMTP is Resend (`noreply@quattro-barbershop.rs`). Dev SMTP is
  Mailtrap's sandbox, which delivers nothing — but appointment mails from dev still
  go out for real through Resend. Dev Site URL is `http://localhost:4200`.
- **Function secrets** on both projects: `RESEND_API_KEY` and `SERVICE_ROLE_KEY`. The
  name without a `SUPABASE_` prefix is what `cancel-appointment` reads.
- **Auth mail templates are per-project dashboard config.** The sign-up confirmation is
  versioned in `supabase/templates/confirm-signup.html` (subject in its header comment)
  and must be pasted into each project by hand.
- **Dev data is a handful of test rows.** `scripts/sync-dev-from-prod.mjs` copies prod
  into dev with e-mails (`korisnikN@example.com`) and phones anonymised and one shared
  password; it **wipes dev first** and needs `PROD_DB_URL` / `DEV_DB_URL` (Session
  pooler strings). It has never been run.
- Dev and prod schemas and edge-function code were identical as of 2026-12-07.

---

## 2. Architecture

Angular 20, standalone components, signals for state, no NgRx. SCSS. Routes are lazy
loaded in `src/app/app.routes.ts`, guarded by `authGuard` / `adminGuard`.

All services are `providedIn: 'root'` (singletons for the whole SPA session):

| service | role |
|---|---|
| `SupabaseService` | thin wrapper around the supabase-js client |
| `AuthService` | session restore, login, profile → `currentUser` signal; `register()` returns `'needs-confirmation'` when sign-up yields no session and then leaves `currentUser` unset |
| `BarberService` | barbers + schedules + closures store, all schedule maths |
| `BookingService` | `appointments` signal, create/cancel, email triggers |
| `EmailService` | invokes `send-email` for appointment confirmation and cancellation (no welcome mail) |
| `ToastService` | **holds one toast at a time** — a new one overwrites the previous |

### Bootstrap chain (important)

`BarberService`'s constructor calls `loadAll()`, so schedule data loads as soon as any
page that injects it (home, booking, my-appointments, admin, cancel-appointment) is
opened. Until 2026-12-07 `AppComponent` injected `BookingService` to run the e-mail
cancel link at bootstrap, which preloaded schedules on every route; it no longer does.

**Nothing may change state on page load.** E-mail security scanners open links and
run their JavaScript (§6).

### `BarberService.loadAll()` contract

- Guarded by a `loaded` flag plus a shared in-flight promise, so concurrent and repeat
  callers do **not** refetch.
- Mutations (`setWorkDay`, `removeWorkDay`, `setGlobalDuration`, the three time-off
  methods, the two closure methods) each reload their own slice via `loadBarbers()` or
  `loadShopClosures()`.
- Therefore `AdminComponent.refresh()` must **not** fetch — it only recomputes views.
  Adding a fetch back there re-introduces duplicate request bursts.

### Shared-state constraint

`barbers()[n].schedule.workDays` is a **single dictionary** consumed by the admin
calendar, Moj Raspored, the Termini tab, *and the public booking page*. Because
`BarberService` is a root singleton, narrowing that dict for one screen narrows it for
all of them. Any per-month or per-barber scoping must **merge** into the cache, never
replace it.

Two related traps:

- `Moj Raspored` derives its month navigation *from loaded data*
  (`monthKeys = Object.keys(scheduleByMonth)`), so fetching only one month would leave
  the month arrows with a single destination.
- `getCalendarMonth` pads the grid with adjacent-month days, so a strict
  calendar-month fetch leaves padding cells wrongly showing "Nije konfigurisan".

---

## 3. Database schema (prod, verified 2026-11-23; dev identical)

`public/SchedulingSchema` is a **stale** hand-written dump — do not trust it. It also
sits in `public/`, which `angular.json` copies wholesale into the build, so it is
served publicly at `https://<site>/SchedulingSchema`.

```
profiles           id uuid PK → auth.users, first_name, last_name, phone,
                   role text (user|admin), barber_id int NULL, created_at
barbers            id serial PK, global_duration int, created_at
barber_work_days   id serial PK, barber_id → barbers, work_date date, active bool,
                   start_time text, end_time text, duration int NULL (per-day
                   override), breaks jsonb, UNIQUE(barber_id, work_date)
barber_time_off    id uuid PK, barber_id → barbers, start_date, end_date,
                   reason (godisnji_odmor|bolovanje|ostalo), note
shop_closures      id uuid PK, closure_date date UNIQUE, reason
appointments       id uuid PK, barber_id → barbers, user_id uuid NULL → auth.users,
                   appointment_date date, appointment_time text, services text[],
                   total_price numeric(10,2), user_name/user_email/user_phone text,
                   status text (confirmed|cancelled), created_at,
                   cancel_token uuid UNIQUE
```

**`barbers` holds no name.** The columns `name`, `role`, `description`, `color`,
`avatar_url` were removed. Barber names come from `profiles.first_name` joined via
`profiles.barber_id` (`BarberService.loadBarbers`). Colours are assigned
programmatically by array index (`BARBER_COLORS`).

Trigger: `on_auth_user_created` on `auth.users` → `handle_new_user()` inserts a
`profiles` row from `raw_user_meta_data`.

Indexes on `appointments`:

- `idx_appointments_lookup (barber_id, appointment_date, status)`
- `idx_appointments_cancel_token (cancel_token)`
- `appointments_confirmed_slot_uniq` — **partial unique** on
  `(barber_id, appointment_date, appointment_time) WHERE status = 'confirmed'`.
  Added 2026-08-12. Partial so cancelling frees the slot for rebooking.

### RLS

**Row Level Security is DISABLED on all six tables.** Policies exist but are inert,
and several are `FOR ALL TO anon USING (true) WITH CHECK (true)` — so enabling RLS
without rewriting them would change nothing. The publishable key, which ships in the
JS bundle, therefore grants full read/write on every table including customer PII.

If you ever enable RLS: `profiles` currently has no anon-read policy, but
`BarberService.loadBarbers` reads `profiles.first_name` anonymously to get barber
names. Without a replacement policy (`barber_id IS NOT NULL`) every barber name on the
site becomes `Barber 1` / `Barber 2`.

---

## 4. Data facts (2026-12-07 unless noted)

- **4 admin profiles for 2 real barbers** (2026-08-12). The two with `barber_id: null`
  are the developer's test accounts (`danivilovski@gmail.com`,
  `danijel.vilovski@sotexsolutions.com`, last sign-in 1 June). Real admins:
  Goran Cvikic → `barber_id 1`, Danilo Markovic → `barber_id 2`.
- `barbers.global_duration`: barber 1 = 15 min, barber 2 = 30 min (2026-08-12).
- 6,203 `appointments`, now ~1,000/month (1,019 created in the 30 days to 2026-12-07;
  ~650/month in summer). About 27% carry a `user_id`; the rest are guest bookings.
- 199 `profiles`. 368 `barber_work_days` — ~48/month, steady since August (174 rows
  were 48 kB raw / 3.6 kB gzipped).
- Of 26 sign-ups in the 90 days to 2026-11-23, 11 (~42%) never confirmed their e-mail,
  and none of those 11 ever signed in. Likely cause, fixed 2026-12-07 (§6): the app
  showed them as signed in. Confirmation mails were sent for all of them, spread out
  over time — not an SMTP or rate-limit problem.
- **PostgREST caps responses at 1000 rows.** Paginate with `Range` headers when
  counting or exporting; a query that silently returns exactly 1000 is truncated.

### Query scoping

- `appointments` reads **are** scoped — admin fetches one barber + one day, the booking
  page one barber + a date range. Both hit `idx_appointments_lookup`.
- `barber_work_days` / `barber_time_off` / `shop_closures` reads are **unbounded** (all
  history, all barbers). Deliberately left as-is: 3.6 kB gzipped at 174 rows, roughly
  double now, ~27 kB projected two years out — the growth rate behind that projection
  has held. Scoping it requires the merge-cache work described in §2.

---

## 5. Dates and times

- `appointment_date` is a `date`; `appointment_time` is **text** `"HH:MM"`. There is no
  timezone stored anywhere. Everything is implicitly Europe/Belgrade wall-clock time.
- Display format is `DD/MM/YYYY`, internal format ISO `YYYY-MM-DD`. Conversions live in
  `BookingService.mapRow` / `displayToIso` and `BarberService.formatIsoToDisplay` /
  `toIsoDate`.
- `displayToIso` emits `YYYY/MM/DD` with slashes for inserts; Postgres accepts it.
- Client-side checks (`BookingService.canCancel`) use browser-local time, which is
  Belgrade for real users — so they are correct. Edge functions run in **UTC**:
  `cancel-appointment` converts with `belgradeToInstant()` (Intl, `Europe/Belgrade`,
  DST-safe). Any new server-side date maths must do the same — `new Date(date +
  'T00:00:00')` there is UTC midnight, not Belgrade midnight.

### Booking-day quirk

`getBookingDaysForBarber` is asymmetric: barber 1 gets the current Mon–Sun week
(`getCurrentWeekDays`, next week if today is Sunday); barber 2 gets today + 2 days.

### Services

`BarberService.ALL_SERVICES` is **hardcoded in TypeScript**, not in the DB — 10 entries,
3 for barber 1 and 7 for barber 2. `HAIRCUT_SERVICE_IDS = [1,4,5,6]`: at least one is
required to book. `SERVICE_GROUPS` makes some barber-2 services mutually exclusive.
`admin.ts` also hardcodes `BARBER1_DEFAULT_BREAKS` (six 15-min breaks), applied only
when configuring a day for barber 1.

---

## 6. Work completed

### Mail scanners cancelled appointments (2026-12-07)

The "Otkaži termin" link in the confirmation mail cancelled on page load:
`AppComponent` read `?token=` at bootstrap and called `cancel-appointment` at once.
Microsoft Defender (Safe Links) opens links in incoming mail in a sandbox browser
that runs JavaScript, so customers with such mailboxes lost their booking ~18 s after
making it and got a "Termin otkazan" mail — arriving *before* the confirmation, which
was held for scanning. Function logs showed the calls from another region than the
customer and without a CORS preflight.

Now `/cancel-appointment` is a real route: the page asks, and only the "Da, otkaži
termin" button calls the function (`BookingService.cancelByToken`). The token stays in
the URL, so a failed attempt can be retried.

### 2-hour cancellation rule (2026-12-07)

The rule in `cancel-appointment` almost never fired: it parsed the appointment as UTC,
inflating the time left by the Belgrade offset. A customer cancelled 13 minutes before
a 13:30 appointment on 2026-09-07; the function had counted 2 h 13 min. Now computed in
`Europe/Belgrade` (§5). Verified on dev: 95 minutes out is refused, where the old code
counted 155 and allowed it.

The refusal also never reached the customer: on a non-2xx response supabase-js returns
`data = null` with the body in `error.context`, so `too_late` read as `unknown`.
`handleCancelLinkFromUrl` now reads `error.context`; the customer sees *"Otkazivanje
nije moguće manje od 2 sata pre termina."* in a red toast.

### Sign-up looked like sign-in (2026-12-07)

With e-mail confirmation on, `signUp` returns a user but **no session**. `register()`
set `currentUser` anyway and redirected home, so people appeared signed in, had no
reason to open the mail, and found themselves signed out later. Now `register()`
leaves them signed out and the register page swaps the form for a "Potvrdite email"
screen.

The separate welcome mail ("you can now book") arrived next to the confirmation and
contradicted it; it is gone. Its tone moved into the confirmation template
(`supabase/templates/confirm-signup.html`), which greets by `{{ .Data.first_name }}`
and has a plain-link fallback.

### Booking form prefill (2026-12-07)

`/book-appointment` has no guard, so nothing awaited session restore and
`ngOnInit` read `currentUser` while it was still `null`. Prefill worked only when
restore happened to win. It now awaits `auth.sessionReady`.

### `cancel-appointment` echoed its error (2026-12-07)

The catch-all returned `err.message` to the caller. With a malformed secret that
message contained the service-role key, and the function is public. It now returns
`unexpected_error` and logs the detail.

### Phone field autofill (2026-12-07)

Chrome filled e-mail addresses into the phone field. Register and booking inputs now
carry `autocomplete`; phone inputs are `type="tel"` with `inputmode="tel"` (numeric
keypad on phones).

### Admin slowness / "must refresh three times" (2026-08-12)

`loadAll()` ran three times per admin page load (bootstrap + `ngOnInit` + `refresh()`),
~15 requests, producing supabase-js
`NavigatorLockAcquireTimeoutError: … auth-token` from auth-token lock contention.
Combined with queries that swallowed their errors, any transient failure rendered a
silently blank admin page recoverable only by reload.

Fixed: `loadAll()` dedupes; `refresh()` no longer fetches; all five schedule queries
throw and surface one toast; the appointments load is awaited behind a
`loadingAppointments` flag.

Request counts: page load 15 → 5, save a day 11 → 5, month navigation 5 → 0.

### Double booking (2026-08-12)

11 slots in prod held two confirmed appointments each, both customers holding
confirmation emails. Root cause: availability was checked against a cached client-side
list with no re-validation and **no DB constraint**. Sub-minute `created_at` gaps were
genuine races; multi-day gaps were stale-cache bookings, including from the admin form.

Fixed: the 11 historical duplicates were resolved (earliest booking kept, later one
cancelled), `appointments_confirmed_slot_uniq` was added, and `23505` now maps to
*"Izabrani termin nije dostupan. Izaberite drugo vreme."* The public booking page
returns the user to step 3 with refreshed availability; the admin form closes and
refreshes. Neither sends a confirmation email on failure.

### Cancelled appointment not clearing from admin (2026-08-12)

A cancellation made from the customer's email link never reached the barber's open
admin page — no Realtime, no polling, and `loadAppointmentsForBarber` only ran on tab
switch or day navigation.

Fixed: a 30 s poll while the Termini tab is open, plus immediate refresh on
`visibilitychange`/`focus`. Background refreshes are *silent* (no loading placeholder,
which would otherwise blank the grid every 30 s). A detail modal whose appointment was
cancelled elsewhere closes itself. `ngOnDestroy` clears the interval and listeners.

---

## 7. Known issues — deliberately deferred

Documented, not fixed. None of these are in progress.

1. **RLS disabled on all tables**, with blanket `anon` policies underneath (§3).
2. **`public/SchedulingSchema` is stale and publicly served** (§3).
3. **Unvalidated `token` interpolated into a service-role PostgREST URL**
   (`cancel-appointment`, the lookup fetch). No working exploit was found — appended
   params AND with the token filter, so the result set cannot be widened — but it is
   the wrong shape. A UUID regex check would also turn today's `lookup_failed` 500 on a
   malformed token into a clean 400.
4. **Customer PII in edge function logs** — the full appointment row (name, email,
   phone) and the raw request body are logged on every cancellation.
5. **`cancel-appointment` returns internal detail to callers**: `lookup_failed` and
   `update_failed` carry the PostgREST error in `detail`, `invalid_body` echoes the
   request in `raw`. No secrets (the catch-all was fixed, §6), but the function is
   public.
6. **"Max 2 appointments per day" is a racy client-side check** (`booking.ts`). Not
   fixable with a unique index; it needs a trigger or an RPC.
7. **`profiles[0]` for the barber name** in the edge function is non-deterministic if
   two profiles ever link to the same `barber_id`.
8. **Admins are bound by the 2-hour rule.** `AdminComponent.cancelSelectedAppointment`
   calls the same `BookingService.cancelAppointment` → `canCancel()` as customers, so a
   barber cannot free a slot less than 2 h ahead. On refusal the admin's own toast
   ("Otkazivanje nije moguće.") overwrites the service's toast that gave the reason.
9. **The cancel page shows no appointment details** — the function only cancels, it
   has no read-only lookup, so the page cannot say which appointment it is about.
10. **Only the Termini tab polls.** Kalendar and Moj Raspored show schedule data, which
    changes rarely, and do not auto-refresh.
11. **An OpenStreetMap iframe loads on the admin page**, competing for connections
    during initial load.
12. **`send-email` HTML sets no `font-family`**, so Outlook desktop renders Times. The
    confirmation template has one. Fix it the next time `send-email` is deployed for
    another reason — a prod deploy just for this is not worth it.
13. **`send-email`'s `welcome` branch is dead code** — nothing calls it since
    2026-12-07. Left in place to avoid a prod deploy.
14. **Sign-up errors show supabase's raw English message** (`register()` toasts
    `error.message`, e.g. "email rate limit exceeded"). `login()` already maps its
    errors to Serbian; `register()` does not.
15. **5 prod rows hold an e-mail address in the phone field** (3 `profiles.phone`,
    2 `appointments.user_phone`), from autofill before the 2026-12-07 fix. Not
    corrected — whether to blank them or ask the customers is the barbers' call.

---

## 8. How to inspect things

### Full schema dump (read-only, run in the SQL editor)

Returns one text column with tables, columns, constraints, RLS status, policies,
triggers, functions, views and enums. See the query used on 2026-08-12 — it unions
`pg_class`/`pg_attribute`/`pg_constraint`/`pg_indexes`/`pg_policies`/`pg_trigger`/
`pg_proc` and orders by section.

### REST introspection with the publishable key

```bash
# row count (note the 1000-row cap — paginate with Range for more)
curl -s -I "$URL/rest/v1/<table>?select=id" \
  -H "apikey: $ANON" -H "Authorization: Bearer $ANON" \
  -H "Prefer: count=exact" -H "Range: 0-0" | grep -i content-range
```

`auth.users` is **not** reachable this way (404). It is through MCP `execute_sql`, or in
Dashboard → Authentication → Users.

Because RLS is off, this key can also **write** to prod. Use it for counts only; never
for test rows — anything inserted shows up in the barbers' calendars.

### Edge functions

```bash
npx supabase login
npx supabase functions download <name> --remote=<ref>
npx supabase functions deploy <name> --remote=<ref> --no-verify-jwt
```

`--no-verify-jwt` is **mandatory** for both functions: the e-mail cancel link calls
`cancel-appointment` without a user session. (`--project-ref` still works but is
deprecated.) Remember they are per-project: a push to `master` deploys the site, never
a function.

### Testing locally

- **Dev test accounts**: insert into `auth.users` + `auth.identities` directly (see
  `scripts/sync-dev-from-prod.mjs`); `on_auth_user_created` builds the profile from
  `raw_user_meta_data`. Supabase sign-up rejects `.test` and `example.com` addresses as
  invalid; login does not check the domain.
- **Testing the 2-hour rule** only proves something when the appointment is 1–2 h out
  (plus the DST offset): closer than that, the old code also refused.
- **The Claude desktop browser pane** often leaves the router outlet empty after a
  reload or deep link (`NavigatorLockAcquireTimeoutError`, aborted view transition).
  It does not reproduce in Chrome. Open a fresh tab, load `/`, navigate by clicks.

---

## 9. Conventions

- **All user-facing strings are Serbian.** Match the existing tone; errors are plain
  and actionable rather than technical.
- Prettier: `printWidth: 100`, `singleQuote: true`, Angular parser for HTML
  (config lives in `package.json`).
- Angular signals for state; `@if` / `@for` template control flow (not `*ngIf`).
- `ToastService` shows one toast at a time — do not fire several in a row expecting all
  to be read.
- Commit messages were just `.` until 2026-12-07; since then a descriptive subject and
  a body saying what broke, why, and how it was verified.
- `master` deploys to prod. Work on a branch and fast-forward when ready.

## 10. Local files not in git

`supabase/.temp/` (CLI state) and `.claude/settings.local.json` (per-machine approval
log) are gitignored. `supabase/functions/`, `supabase/templates/`, `scripts/` and
`.claude/launch.json` (local preview server) **are** tracked.
