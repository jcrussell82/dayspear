// Google Analytics 4 — server-side events for the DaySpear GA4 property (Measurement Protocol):
//   sign_up   once per new account (POST /signup/complete)
//   purchase  each paid Stripe invoice: first upgrade and every renewal (webhook invoice.paid)
//   refund    each Stripe refund (webhook charge.refunded)
// The Google tag never loads on the sign-up or app screens, so the browser can't send these.
// Sent to the same GA4 property as the public site — no new tag — and never with personal data:
// only the anonymous GA browser/session IDs from the site's own _ga cookies (stored on the business
// at sign-up), plan names, amounts and Stripe invoice IDs.
// Each attempt writes one "[ga4] …" line to the function logs (no IDs, amounts or personal data),
// so a missing event can be traced in Supabase › Edge Functions › api › Logs.
import { config } from './config.js';

const CLIENT_ID = /^\d{1,12}\.\d{1,12}$/;
const SESSION_ID = /^\d{1,12}$/;

// Validates what the browser sent (or what was stored). Anything unexpected → no event.
export function gaIds(raw) {
  const cid = String(raw?.client_id ?? ''), sid = String(raw?.session_id ?? '');
  if (!CLIENT_ID.test(cid)) return null;
  return { client_id: cid, session_id: SESSION_ID.test(sid) ? sid : null };
}
// The IDs stored on a business row, if any.
export const bizGaIds = biz => gaIds({ client_id: biz?.ga_client_id, session_id: biz?.ga_session_id });

// Never throws and never takes more than ~5s: analytics must not hold up or break anything.
async function send(name, ids, params, why) {
  const { measurementId, apiSecret, base } = config.ga4;
  if (!measurementId || !apiSecret) { console.log(`[ga4] ${name} skipped: ${!measurementId ? 'GA4_MEASUREMENT_ID' : 'GA4_API_SECRET'} is not set`); return false; }
  if (!ids) { console.log(`[ga4] ${name} skipped: ${why}`); return false; }
  params = { ...params, engagement_time_msec: 1 };
  if (ids.session_id) params.session_id = ids.session_id;
  const body = JSON.stringify({ client_id: ids.client_id, events: [{ name, params }] });
  const qs = `?measurement_id=${encodeURIComponent(measurementId)}&api_secret=${encodeURIComponent(apiSecret)}`;
  const post = (path, ms) => fetch(base + path + qs, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(ms), body });
  try {
    const r = await post('/mp/collect', 2500);
    let note = `sent, Google answered ${r.status}${ids.session_id ? '' : ' (no session ID)'}`;
    // Google accepts bad requests silently; with GA4_DEBUG=true, also ask its validation endpoint why.
    if (config.ga4.debug) {
      try { const v = await (await post('/debug/mp/collect', 2500)).json(); const m = (v.validationMessages || []).map(x => `${x.validationCode}: ${x.description}`); note += m.length ? ' — validation: ' + m.join('; ') : ' — validation: OK'; }
      catch (e) { note += ' — validation check failed: ' + (e?.name || e); }
    }
    console.log(`[ga4] ${name} ${note}`);
    return r.ok;
  } catch (e) { console.log(`[ga4] ${name} not sent:`, e?.name || String(e)); return false; }
}

export function sendSignUp(raw) {
  return send('sign_up', gaIds(raw), { method: 'email' },
    `no Google Analytics ID from the browser (${raw ? 'unexpected format' : 'no _ga cookie — tag blocked, opted out, or the visitor never loaded a public page'})`);
}

const NO_STORED = 'this business has no Google Analytics ID (signed up before Dec 2026, or without a _ga cookie)';
const money = cents => Math.round(Number(cents) || 0) / 100;

// One paid invoice. transaction_id = the Stripe invoice ID, so GA4 drops accidental repeats.
export function sendPurchase(biz, { invoiceId, cents, currency, plan, reason }) {
  const value = money(cents);
  return send('purchase', bizGaIds(biz), {
    transaction_id: invoiceId, value, currency: String(currency || 'usd').toUpperCase(),
    ...(reason ? { billing_reason: String(reason).slice(0, 40) } : {}),
    items: [{ item_id: plan?.id || 'subscription', item_name: plan ? `DaySpear ${plan.name}` : 'DaySpear subscription', price: value, quantity: 1 }],
  }, NO_STORED);
}

// A refund of (part of) a paid invoice — same transaction_id as its purchase.
export function sendRefund(biz, { invoiceId, cents, currency }) {
  return send('refund', bizGaIds(biz), { transaction_id: invoiceId, value: money(cents), currency: String(currency || 'usd').toUpperCase() }, NO_STORED);
}
