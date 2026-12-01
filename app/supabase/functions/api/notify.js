// Emails for DaySpear's operators (the ADMIN_EMAILS addresses): new sign-ups, new paid plans,
// plan changes, cancellations, resumed plans and ended plans. Sent through Resend like every other
// DaySpear email. Never throws: a failed notification must not break a sign-up or a Stripe webhook.
// Set ADMIN_NOTIFY=off to stop them. Each attempt writes one "[notify] …" log line (kind only).
import { config, emailEnabled } from './config.js';
import { sendEmail } from './mail.js';

export async function notifyAdmins(kind, subject, lines) {
  try {
    const to = config.adminEmails;
    if (config.adminNotify === false) { console.log(`[notify] ${kind} skipped: ADMIN_NOTIFY is off`); return 0; }
    if (!to.length) { console.log(`[notify] ${kind} skipped: ADMIN_EMAILS is not set`); return 0; }
    if (!emailEnabled()) { console.log(`[notify] ${kind} skipped: email (RESEND_API_KEY) is not set up`); return 0; }
    const text = lines.filter(Boolean).join('\n') + '\n\nOpen the admin dashboard for details.';
    let sent = 0;
    for (const addr of to) if (await sendEmail(addr, subject, text, `${config.appUrl}/#admin`, 'Open admin dashboard').catch(() => false)) sent++;
    console.log(`[notify] ${kind} sent to ${sent} of ${to.length}`);
    return sent;
  } catch (e) { console.log(`[notify] ${kind} failed:`, e?.message || String(e)); return 0; }
}
