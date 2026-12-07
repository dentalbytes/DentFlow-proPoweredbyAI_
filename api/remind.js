// Appointment reminders: sends one SMS (Twilio) or one email (Resend).
//
//   GET  /api/remind  -> { sms: boolean, email: boolean }   which channels are configured
//   POST /api/remind  { channel: 'sms'|'email', to, subject?, body }
//
// Environment variables (Vercel → Project → Settings → Environment Variables):
//   TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM   (a +1… number or an MG… Messaging Service SID)
//   RESEND_API_KEY, REMINDER_FROM_EMAIL                  (e.g. "Smile Dental <reminders@yourclinic.com>")
//
// SECURITY NOTE: the app has no server-side login yet, so this endpoint only checks that the
// request comes from the app's own origin. Put real authentication in front of it before
// connecting a paid Twilio/Resend account to a public URL.

const MAX_BODY = 1000;

function toE164(raw) {
  const s = String(raw || '').trim();
  if (/^\+[1-9]\d{7,14}$/.test(s)) return s;
  const d = s.replace(/\D/g, '');
  if (d.length === 10) return '+1' + d;
  if (d.length === 11 && d.startsWith('1')) return '+' + d;
  return null;
}

module.exports = async function handler(req, res) {
  const env = process.env;
  const smsReady = !!(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_FROM);
  const emailReady = !!(env.RESEND_API_KEY && env.REMINDER_FROM_EMAIL);

  if (req.method === 'GET') return res.status(200).json({ sms: smsReady, email: emailReady });
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // Same-origin check (browsers always send Origin on cross-site POSTs).
  const origin = req.headers.origin;
  if (origin) {
    let ok = false;
    try { ok = new URL(origin).host === req.headers.host; } catch {}
    if (!ok) return res.status(403).json({ error: 'Forbidden' });
  }

  let payload = req.body;
  if (typeof payload === 'string') { try { payload = JSON.parse(payload); } catch { payload = {}; } }
  const { channel, to, subject, body } = payload || {};
  if (typeof body !== 'string' || !body.trim()) return res.status(400).json({ error: 'Message is empty' });
  if (body.length > MAX_BODY) return res.status(400).json({ error: 'Message is too long' });

  try {
    if (channel === 'sms') {
      if (!smsReady) return res.status(501).json({ error: 'SMS is not configured' });
      const phone = toE164(to);
      if (!phone) return res.status(400).json({ error: 'Phone number is not a valid mobile number' });
      const params = new URLSearchParams({ To: phone, Body: body });
      if (env.TWILIO_FROM.startsWith('MG')) params.set('MessagingServiceSid', env.TWILIO_FROM);
      else params.set('From', env.TWILIO_FROM);
      const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Messages.json`, {
        method: 'POST',
        headers: {
          Authorization: 'Basic ' + Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString('base64'),
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: params,
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return res.status(502).json({ error: j.message || 'SMS provider error' });
      return res.status(200).json({ ok: true, id: j.sid });
    }

    if (channel === 'email') {
      if (!emailReady) return res.status(501).json({ error: 'Email is not configured' });
      const email = String(to || '').trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Email address is not valid' });
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: env.REMINDER_FROM_EMAIL,
          to: [email],
          subject: String(subject || 'Appointment reminder').slice(0, 200),
          text: body,
        }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return res.status(502).json({ error: j.message || 'Email provider error' });
      return res.status(200).json({ ok: true, id: j.id });
    }

    return res.status(400).json({ error: 'Unknown channel' });
  } catch (e) {
    return res.status(502).json({ error: 'Could not reach the provider' });
  }
};
