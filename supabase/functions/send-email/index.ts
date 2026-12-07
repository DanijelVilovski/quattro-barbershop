import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';

const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY')!;
const FROM_EMAIL = 'Quattro Barbershop <noreply@quattro-barbershop.rs>';

interface EmailRequest {
  type: 'appointment_confirmed' | 'appointment_cancelled' | 'welcome';
  to: string;
  data: Record<string, any>;
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', {
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'POST',
        'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
      },
    });
  }

  try {
    const { type, to, data }: EmailRequest = await req.json();
    const { subject, html } = buildEmail(type, data);

    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${RESEND_API_KEY}`,
      },
      body: JSON.stringify({
        from: FROM_EMAIL,
        to: [to],
        subject,
        html,
      }),
    });

    const result = await res.json();

    if (!res.ok) {
      return new Response(JSON.stringify({ error: result }), {
        status: 400,
        headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
      });
    }

    return new Response(JSON.stringify({ success: true, id: result.id }), {
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
    });
  }
});

function buildEmail(type: string, data: Record<string, any>): { subject: string; html: string } {
  // Using inline styles only — no <style> block for max email client compatibility
  const container = `style="max-width:520px;margin:0 auto;padding:40px 20px;"`;
  const card = `style="background:#171717;border:1px solid #262626;border-radius:16px;padding:32px;"`;
  const logo = `style="text-align:center;margin-bottom:24px;"`;
  const logoText = `style="font-size:24px;font-weight:800;letter-spacing:2px;color:#eab308;"`;
  const footer = `style="text-align:center;margin-top:24px;font-size:12px;color:#6b7280;"`;

  const detailRow = (label: string, value: string, highlight = false) =>
    `<table width="100%" cellpadding="0" cellspacing="0" style="border-bottom:1px solid #262626;">
      <tr>
        <td style="padding:12px 0;font-size:14px;color:#9ca3af;width:100px;">${label}:</td>
        <td style="padding:12px 0;font-size:14px;color:${highlight ? '#eab308' : '#ffffff'};font-weight:600;text-align:right;">${value}</td>
      </tr>
    </table>`;

  const badgeGreen = `style="display:inline-block;padding:6px 16px;border-radius:8px;font-size:13px;font-weight:700;background:#14532d;color:#22c55e;"`;
  const badgeRed = `style="display:inline-block;padding:6px 16px;border-radius:8px;font-size:13px;font-weight:700;background:#7f1d1d;color:#ef4444;"`;

  const footerBlock = `
    <div ${footer}>
      <p style="margin:8px 0;">Quattro Barbershop · Banatska 7, Novi Sad 21000</p>
      <p style="margin:8px 0;">📞 063 8170205</p>
    </div>`;

  switch (type) {
    case 'appointment_confirmed':
      return {
        subject: `💈 Termin potvrđen — ${data.date} u ${data.time}h`,
        html: `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body>
  <div ${container}>
    <div ${card}>
      <div ${logo}><span ${logoText}>QUATTRO BARBERSHOP</span></div>
      <h1 style="font-size:22px;font-weight:700;margin:0 0 8px;color:#ffffff;">Termin je zakazan!</h1>
      <p style="margin:0 0 24px;"><span ${badgeGreen}>Potvrđeno</span></p>
      <p style="color:#9ca3af;margin-bottom:24px;font-size:14px;line-height:1.6;">Hvala vam na poverenju. Vidimo se!</p>
      ${detailRow('Barber', data.barber)}
      ${detailRow('Datum', data.date)}
      ${detailRow('Vreme', data.time + 'h')}
      ${detailRow('Usluge', data.services)}
      ${detailRow('Cena', data.price + ' RSD', true)}
      ${data.cancelUrl ? `
      <p style="margin-top:28px;text-align:center;">
        <a href="${data.cancelUrl}"
          style="display:inline-block;padding:14px 32px;background-color:#262626;color:#ef4444;border:1px solid #7f1d1d;border-radius:10px;text-decoration:none;font-weight:700;font-size:14px;">
          Otkaži termin
        </a>
      </p>
      <p style="color:#6b7280;font-size:13px;margin-top:16px;line-height:1.5;text-align:center;">Otkazivanje je moguće najkasnije 2 sata pre termina.</p>
      ` : `
      <p style="color:#6b7280;font-size:13px;margin-top:24px;line-height:1.5;">Otkazivanje je moguće najkasnije 2 sata pre termina.</p>
      `}
    </div>
    ${footerBlock}
  </div>
</body></html>`,
      };

    case 'appointment_cancelled':
      return {
        subject: `❌ Termin otkazan — ${data.date} u ${data.time}h`,
        html: `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body>
  <div ${container}>
    <div ${card}>
      <div ${logo}><span ${logoText}>QUATTRO BARBERSHOP</span></div>
      <h1 style="font-size:22px;font-weight:700;margin:0 0 8px;color:#ffffff;">Termin je otkazan</h1>
      <p style="margin:0 0 24px;"><span ${badgeRed}>Otkazano</span></p>
      <p style="color:#9ca3af;margin-bottom:24px;font-size:14px;line-height:1.6;">Vaš termin je uspešno otkazan.</p>
      ${detailRow('Barber', data.barber)}
      ${detailRow('Datum', data.date)}
      ${detailRow('Vreme', data.time + 'h')}
      <p style="color:#9ca3af;font-size:14px;margin-top:24px;line-height:1.6;">Možete zakazati novi termin u bilo kom trenutku na našem sajtu.</p>
    </div>
    ${footerBlock}
  </div>
</body></html>`,
      };

    case 'welcome':
      return {
        subject: `💈 Dobrodošli u Quattro Barbershop!`,
        html: `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body>
  <div ${container}>
    <div ${card}>
      <div ${logo}><span ${logoText}>QUATTRO BARBERSHOP</span></div>
      <h1 style="font-size:22px;font-weight:700;margin:0 0 16px;color:#ffffff;">Dobrodošli, ${data.name}!</h1>
      <p style="color:#d1d5db;line-height:1.7;font-size:14px;margin-bottom:8px;">
        Hvala što ste se registrovali. Sada možete zakazivati termine brže
        i lakše, pratiti istoriju poseta i upravljati svojim rezervacijama.
      </p>
      <p style="margin-top:28px;text-align:center;">
        <a href="${data.siteUrl}/book-appointment"
          style="display:inline-block;padding:14px 32px;background-color:#eab308;color:#171717;border-radius:10px;text-decoration:none;font-weight:700;font-size:16px;">
          Zakaži prvi termin →
        </a>
      </p>
    </div>
    ${footerBlock}
  </div>
</body></html>`,
      };

    default:
      return { subject: 'Quattro Barbershop', html: '<p>Obaveštenje</p>' };
  }
}
