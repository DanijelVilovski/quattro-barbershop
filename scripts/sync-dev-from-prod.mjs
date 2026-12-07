// Kopira prod podatke u dev bazu, sa anonimizovanim mejlovima i telefonima.
// Imena, datumi, termini i cene ostaju verni.
//
//   $env:PROD_DB_URL = "postgresql://postgres.mwltlxtabdukhyyprdaq:...@...pooler.supabase.com:5432/postgres"
//   $env:DEV_DB_URL  = "postgresql://postgres.fwhuipombndvqulkdcno:...@...pooler.supabase.com:5432/postgres"
//   node scripts/sync-dev-from-prod.mjs

import pg from 'pg';
import bcrypt from 'bcryptjs';

const PROD_REF = 'mwltlxtabdukhyyprdaq';
const DEV_REF = 'fwhuipombndvqulkdcno';

const PROD_URL = process.env.PROD_DB_URL;
const DEV_URL = process.env.DEV_DB_URL;
const USER_PASSWORD = process.env.DEV_USER_PASSWORD ?? 'devtest123';

if (!PROD_URL || !DEV_URL) {
  console.error('Nedostaje PROD_DB_URL ili DEV_DB_URL.');
  process.exit(1);
}
if (!PROD_URL.includes(PROD_REF) || !DEV_URL.includes(DEV_REF)) {
  console.error('Connection stringovi ne odgovaraju očekivanim projektima. Prekidam.');
  process.exit(1);
}

const prod = new pg.Client({ connectionString: PROD_URL });
const dev = new pg.Client({ connectionString: DEV_URL });

const log = (...a) => console.log(...a);

/** Deterministička anonimizacija: isti pravi mejl uvek daje isti lažni. */
const emailMap = new Map();
function fakeEmail(real) {
  if (!real) return '';
  const key = real.toLowerCase().trim();
  // example.com je rezervisan domen; .test Supabase odbija kao nevalidan
  if (!emailMap.has(key)) emailMap.set(key, `korisnik${emailMap.size + 1}@example.com`);
  return emailMap.get(key);
}
function fakePhone(real) {
  if (!real) return '';
  const n = String(fakeEmail(real).match(/\d+/)?.[0] ?? emailMap.size).padStart(7, '0');
  return `06${n.slice(-7)}`;
}

/** Ubacuje redove u serijama, parametrizovano. */
async function insertRows(table, columns, rows, chunk = 500) {
  for (let i = 0; i < rows.length; i += chunk) {
    const slice = rows.slice(i, i + chunk);
    const values = [];
    const params = [];
    slice.forEach((row, r) => {
      const ph = columns.map((_, c) => `$${r * columns.length + c + 1}`);
      values.push(`(${ph.join(',')})`);
      params.push(...columns.map((c) => row[c]));
    });
    await dev.query(
      `insert into ${table} (${columns.join(',')}) values ${values.join(',')}`,
      params,
    );
  }
  log(`  ${table}: ${rows.length}`);
}

async function main() {
  await prod.connect();
  await dev.connect();

  // Prod se otvara isključivo za čitanje.
  await prod.query('set session characteristics as transaction read only');

  log('Brišem dev podatke...');
  await dev.query('delete from appointments');
  await dev.query('delete from profiles');
  await dev.query('delete from auth.identities');
  await dev.query('delete from auth.users');
  await dev.query('delete from barber_work_days');
  await dev.query('delete from barber_time_off');
  await dev.query('delete from shop_closures');
  await dev.query('delete from barbers');

  log('Kopiram raspored...');
  const barbers = (await prod.query('select id, global_duration, created_at from barbers')).rows;
  await insertRows('barbers', ['id', 'global_duration', 'created_at'], barbers);
  await dev.query("select setval('barbers_id_seq', (select max(id) from barbers))");

  const workDays = (
    await prod.query(
      'select id, barber_id, work_date, active, start_time, end_time, duration, breaks, created_at from barber_work_days',
    )
  ).rows;
  await insertRows(
    'barber_work_days',
    ['id', 'barber_id', 'work_date', 'active', 'start_time', 'end_time', 'duration', 'breaks', 'created_at'],
    workDays,
  );
  await dev.query("select setval('barber_work_days_id_seq', (select max(id) from barber_work_days))");

  const timeOff = (
    await prod.query(
      'select id, barber_id, start_date, end_date, reason, note, created_at from barber_time_off',
    )
  ).rows;
  await insertRows(
    'barber_time_off',
    ['id', 'barber_id', 'start_date', 'end_date', 'reason', 'note', 'created_at'],
    timeOff,
  );

  const closures = (
    await prod.query('select id, closure_date, reason, created_at from shop_closures')
  ).rows;
  await insertRows('shop_closures', ['id', 'closure_date', 'reason', 'created_at'], closures);

  log(`Kreiram naloge (lozinka za sve: ${USER_PASSWORD})...`);
  const hash = bcrypt.hashSync(USER_PASSWORD, 10);
  const users = (
    await prod.query(`
      select u.id, u.email, u.created_at, u.email_confirmed_at, u.last_sign_in_at,
             u.raw_user_meta_data, p.first_name, p.last_name, p.phone, p.role, p.barber_id,
             p.created_at as profile_created_at
      from auth.users u join public.profiles p on p.id = u.id
      order by u.created_at
    `)
  ).rows;

  // Trigger on_auth_user_created sam pravi profile iz raw_user_meta_data.
  await insertRows(
    'auth.users',
    ['instance_id', 'id', 'aud', 'role', 'email', 'encrypted_password', 'email_confirmed_at',
     'created_at', 'updated_at', 'last_sign_in_at', 'raw_app_meta_data', 'raw_user_meta_data',
     'confirmation_token', 'recovery_token', 'email_change_token_new', 'email_change'],
    users.map((u) => ({
      instance_id: '00000000-0000-0000-0000-000000000000',
      id: u.id,
      aud: 'authenticated',
      role: 'authenticated',
      email: fakeEmail(u.email),
      encrypted_password: hash,
      email_confirmed_at: u.email_confirmed_at,
      created_at: u.created_at,
      updated_at: u.created_at,
      last_sign_in_at: u.last_sign_in_at,
      raw_app_meta_data: JSON.stringify({ provider: 'email', providers: ['email'] }),
      raw_user_meta_data: JSON.stringify({
        first_name: u.first_name,
        last_name: u.last_name,
        phone: fakePhone(u.email),
      }),
      confirmation_token: '',
      recovery_token: '',
      email_change_token_new: '',
      email_change: '',
    })),
    200,
  );

  // Bez identity reda prijava lozinkom ne radi.
  await insertRows(
    'auth.identities',
    ['id', 'user_id', 'identity_data', 'provider', 'provider_id', 'last_sign_in_at', 'created_at', 'updated_at'],
    users.map((u) => ({
      id: crypto.randomUUID(),
      user_id: u.id,
      identity_data: JSON.stringify({ sub: u.id, email: fakeEmail(u.email) }),
      provider: 'email',
      provider_id: u.id,
      last_sign_in_at: u.last_sign_in_at,
      created_at: u.created_at,
      updated_at: u.created_at,
    })),
    200,
  );

  log('Dopunjavam profile (role, barber_id)...');
  for (const u of users) {
    await dev.query('update profiles set role = $2, barber_id = $3, created_at = $4 where id = $1', [
      u.id,
      u.role,
      u.barber_id,
      u.profile_created_at,
    ]);
  }

  log('Kopiram rezervacije...');
  const appts = (
    await prod.query(`
      select id, barber_id, user_id, appointment_date, appointment_time, services,
             total_price, user_name, user_email, user_phone, status, created_at, cancel_token
      from appointments order by created_at
    `)
  ).rows;
  await insertRows(
    'appointments',
    ['id', 'barber_id', 'user_id', 'appointment_date', 'appointment_time', 'services',
     'total_price', 'user_name', 'user_email', 'user_phone', 'status', 'created_at', 'cancel_token'],
    appts.map((a) => ({
      ...a,
      user_email: fakeEmail(a.user_email),
      user_phone: fakePhone(a.user_email),
    })),
    300,
  );

  log(`\nGotovo. ${users.length} naloga, ${appts.length} rezervacija, ${emailMap.size} jedinstvenih mejlova.`);
  await prod.end();
  await dev.end();
}

main().catch(async (e) => {
  console.error('\nPUKLO:', e.message);
  await prod.end().catch(() => {});
  await dev.end().catch(() => {});
  process.exit(1);
});
