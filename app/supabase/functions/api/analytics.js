// Google Analytics 4 — one server-side `sign_up` event per new account (Measurement Protocol).
// The Google tag never loads on the sign-up or app screens, so the browser can't send this itself.
// Sent to the same DaySpear GA4 property as the public site: no new tag, no personal data —
// only the anonymous GA browser ID and session ID that the site's own _ga cookies already hold.
import { config } from './config.js';

const CLIENT_ID = /^\d{1,12}\.\d{1,12}$/;
const SESSION_ID = /^\d{1,12}$/;

// Validates what the browser sent. Anything unexpected → no event.
export function gaIds(raw) {
  const cid = String(raw?.client_id ?? ''), sid = String(raw?.session_id ?? '');
  if (!CLIENT_ID.test(cid)) return null;
  return { client_id: cid, session_id: SESSION_ID.test(sid) ? sid : null };
}

// Never throws and never takes more than ~2.5s: analytics must not hold up or break a sign-up.
export async function sendSignUp(raw) {
  const { measurementId, apiSecret, base } = config.ga4;
  const ids = gaIds(raw);
  if (!measurementId || !apiSecret || !ids) return false;
  const params = { method: 'email', engagement_time_msec: 1 };
  if (ids.session_id) params.session_id = ids.session_id;
  try {
    const url = `${base}/mp/collect?measurement_id=${encodeURIComponent(measurementId)}&api_secret=${encodeURIComponent(apiSecret)}`;
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(2500),
      body: JSON.stringify({ client_id: ids.client_id, events: [{ name: 'sign_up', params }] }) });
    return r.ok;
  } catch (e) { console.warn('[ga4] sign_up not sent:', e?.name || e); return false; }
}
