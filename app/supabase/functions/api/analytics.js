// Google Analytics 4 — one server-side `sign_up` event per new account (Measurement Protocol).
// The Google tag never loads on the sign-up or app screens, so the browser can't send this itself.
// Sent to the same DaySpear GA4 property as the public site: no new tag, no personal data —
// only the anonymous GA browser ID and session ID that the site's own _ga cookies already hold.
// Each attempt writes one "[ga4] …" line to the function logs (no IDs or personal data), so a
// missing event can be traced in Supabase › Edge Functions › api › Logs.
import { config } from './config.js';

const CLIENT_ID = /^\d{1,12}\.\d{1,12}$/;
const SESSION_ID = /^\d{1,12}$/;

// Validates what the browser sent. Anything unexpected → no event.
export function gaIds(raw) {
  const cid = String(raw?.client_id ?? ''), sid = String(raw?.session_id ?? '');
  if (!CLIENT_ID.test(cid)) return null;
  return { client_id: cid, session_id: SESSION_ID.test(sid) ? sid : null };
}

// Never throws and never takes more than ~5s: analytics must not hold up or break a sign-up.
export async function sendSignUp(raw) {
  const { measurementId, apiSecret, base } = config.ga4;
  if (!measurementId || !apiSecret) { console.log(`[ga4] sign_up skipped: ${!measurementId ? 'GA4_MEASUREMENT_ID' : 'GA4_API_SECRET'} is not set`); return false; }
  if (!/^G-[A-Z0-9]+$/.test(measurementId)) console.log('[ga4] warning: GA4_MEASUREMENT_ID should look like G-XXXXXXX');
  const ids = gaIds(raw);
  if (!ids) { console.log(`[ga4] sign_up skipped: no Google Analytics ID from the browser (${raw ? 'unexpected format' : 'no _ga cookie — tag blocked, opted out, or the visitor never loaded a public page'})`); return false; }
  const params = { method: 'email', engagement_time_msec: 1 };
  if (ids.session_id) params.session_id = ids.session_id;
  const body = JSON.stringify({ client_id: ids.client_id, events: [{ name: 'sign_up', params }] });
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
    console.log('[ga4] sign_up ' + note);
    return r.ok;
  } catch (e) { console.log('[ga4] sign_up not sent:', e?.name || String(e)); return false; }
}
