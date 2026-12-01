// Stripe subscription billing through Stripe's REST API (no SDK needed).
//   POST /billing/checkout → Stripe-hosted Checkout page for the chosen plan (owner only)
//   POST /billing/portal   → Stripe-hosted Customer Portal (change plan or card, invoices, cancel)
//   POST /stripe/webhook   → keeps each business's plan in sync with Stripe
// Card details are only ever entered on Stripe's pages — DaySpear never sees them.
import { config, stripeEnabled } from './config.js';
import { db } from './db.js';
import { HttpError } from './errors.js';
import { PLANS, planById, PRICING } from './plans.js';
import { sendPurchase, sendRefund } from './analytics.js';
import { notifyAdmins } from './notify.js';

async function stripe(method, path, params) {
  if (!stripeEnabled()) throw new HttpError(501, 'Payments aren’t set up yet. Add your Stripe test keys to the Supabase function secrets.', { code: 'stripe_not_configured' });
  const body = params ? new URLSearchParams(flatten(params)) : undefined;
  const r = await fetch(`${config.stripe.apiBase}/v1${path}`, {
    method, body,
    headers: { Authorization: `Bearer ${config.stripe.secretKey}`, ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}), 'Stripe-Version': '2024-06-20' },
  });
  const json = await r.json();
  if (!r.ok) { console.error('[stripe]', r.status, json.error?.message); throw new HttpError(502, 'Stripe couldn’t complete that request. Please try again.'); }
  return json;
}
// true if the object exists in this Stripe account and mode (and isn't deleted)
async function stripeExists(path) {
  const r = await fetch(`${config.stripe.apiBase}/v1${path}`, { headers: { Authorization: `Bearer ${config.stripe.secretKey}`, 'Stripe-Version': '2024-06-20' } });
  if (r.status === 404) return false;
  if (!r.ok) return true; // unsure (rate limit, outage): let the real request decide
  const j = await r.json().catch(() => ({}));
  return !j.deleted;
}
// Stripe expects nested form fields like line_items[0][price]=...
function flatten(obj, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === 'object') flatten(v, key, out); else out[key] = String(v);
  }
  return out;
}

const priceFor = plan => config.stripe.prices[plan.stripePriceEnv] || '';
const planForPrice = priceId => PLANS.find(p => p.stripePriceEnv && config.stripe.prices[p.stripePriceEnv] === priceId);

export async function createCheckout(biz, owner, planId) {
  const plan = planById(planId);
  if (!plan.stripePriceEnv) throw new HttpError(400, 'Choose a paid plan.');
  const price = priceFor(plan);
  if (!price && stripeEnabled()) throw new HttpError(501, `The Stripe price for ${plan.name} isn’t set (${plan.stripePriceEnv}).`, { code: 'stripe_price_missing' });
  if (price && !price.startsWith('price_')) throw new HttpError(501, `${plan.stripePriceEnv} should be a Stripe price ID (price_…), not “${price.slice(0, 5)}…”. Copy it from the price, not the product.`, { code: 'stripe_price_invalid' });
  if (biz.stripe_subscription_id && ['active', 'trialing', 'past_due'].includes(biz.subscription_status)) return createPortal(biz); // already subscribed
  let customer = biz.stripe_customer_id;
  // A customer saved while testing doesn't exist in live mode (or another Stripe account): start a fresh one.
  if (customer && !(await stripeExists(`/customers/${customer}`))) {
    customer = null;
    await db.update('businesses', `id=${db.eq(biz.id)}`, { stripe_customer_id: null, stripe_subscription_id: null, subscription_status: null });
  }
  if (!customer) {
    const c = await stripe('POST', '/customers', { name: biz.name, email: owner.email || undefined, metadata: { business_id: biz.id } });
    customer = c.id;
    await db.update('businesses', `id=${db.eq(biz.id)}`, { stripe_customer_id: customer });
  }
  const session = await stripe('POST', '/checkout/sessions', {
    mode: 'subscription', customer, client_reference_id: biz.id,
    line_items: [{ price, quantity: 1 }],
    subscription_data: { metadata: { business_id: biz.id, plan_id: plan.id } },
    metadata: { business_id: biz.id, plan_id: plan.id },
    success_url: `${config.appUrl}/#app/settings/plan?checkout=success`,
    cancel_url: `${config.appUrl}/#app/settings/plan?checkout=cancelled`,
    allow_promotion_codes: 'true',
    billing_address_collection: 'auto',
    ...(config.stripe.requireTerms ? { consent_collection: { terms_of_service: 'required' } } : {}),
  });
  return { url: session.url };
}

export async function createPortal(biz) {
  if (!biz.stripe_customer_id || !(await stripeExists(`/customers/${biz.stripe_customer_id}`))) throw new HttpError(400, 'There’s no billing account yet — choose a paid plan first.');
  const s = await stripe('POST', '/billing_portal/sessions', { customer: biz.stripe_customer_id, return_url: `${config.appUrl}/#app/settings/plan` });
  return { url: s.url };
}

// Verify the Stripe-Signature header (HMAC-SHA256 over "timestamp.payload").
export async function verifyWebhook(raw, header) {
  if (!config.stripe.webhookSecret) throw new HttpError(501, 'STRIPE_WEBHOOK_SECRET is not set.');
  const parts = String(header || '').split(',').map(p => p.split('='));
  const t = Number((parts.find(p => p[0] === 't') || [])[1]);
  const sigs = parts.filter(p => p[0] === 'v1').map(p => p[1]);
  if (!t || !sigs.length) throw new HttpError(400, 'Missing signature');
  if (Math.abs(Date.now() / 1000 - t) > 300) throw new HttpError(400, 'Signature too old');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(config.stripe.webhookSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${raw}`));
  const expected = [...new Uint8Array(mac)].map(b => b.toString(16).padStart(2, '0')).join('');
  const same = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
  if (!sigs.some(s => same(s, expected))) throw new HttpError(400, 'Bad signature');
  return JSON.parse(raw);
}

export async function handleWebhook(event) {
  const fresh = await db.insert('stripe_events', { id: event.id, type: event.type }, 'resolution=ignore-duplicates,return=representation');
  if (!fresh || !fresh.length) return 'duplicate';
  const o = event.data?.object || {};
  switch (event.type) {
    case 'checkout.session.completed': {
      const bizId = o.client_reference_id || o.metadata?.business_id;
      if (bizId && o.subscription) {
        const biz = await db.one('businesses', `id=${db.eq(bizId)}`);
        if (biz) await db.update('businesses', `id=${db.eq(bizId)}`, { stripe_customer_id: biz.stripe_customer_id || o.customer, stripe_subscription_id: o.subscription });
        try { await applySubscription(await stripe('GET', `/subscriptions/${o.subscription}`)); } catch (e) { console.error('[stripe] fetch subscription failed', e.message); }
      }
      break;
    }
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
      await applySubscription(o);
      break;
    case 'invoice.paid': // first payment and every renewal → GA4 purchase
      await onInvoicePaid(o);
      break;
    case 'charge.refunded': // → GA4 refund
      await onChargeRefunded(o, event.data?.previous_attributes);
      break;
    case 'invoice.payment_failed':
    { // the subscription id moved under `parent` in newer Stripe API versions
      const subId = o.subscription || o.parent?.subscription_details?.subscription;
      if (subId) await db.update('businesses', `stripe_subscription_id=${db.eq(typeof subId === 'string' ? subId : subId.id)}`, { subscription_status: 'past_due' });
    }
      break;
    default: break;
  }
  return 'ok';
}

const idOf = x => (x && typeof x === 'object' ? x.id : x) || null;
async function findBusiness({ subId, bizId, customer }) {
  let biz = subId ? await db.one('businesses', `stripe_subscription_id=${db.eq(subId)}`) : null;
  if (!biz && bizId) biz = await db.one('businesses', `id=${db.eq(bizId)}`);
  if (!biz && customer) biz = await db.one('businesses', `stripe_customer_id=${db.eq(customer)}`);
  return biz;
}
// Records a one-off key (in stripe_events) and says whether this is the first time — stops
// duplicate notification emails when two Stripe events report the same change at once.
async function firstTime(key) {
  try { const r = await db.insert('stripe_events', { id: key, type: 'notify' }, 'resolution=ignore-duplicates,return=representation'); return !!(r && r.length); }
  catch { return true; }
}
const usd = n => `${PRICING.currency}${n}${PRICING.period}`;
const day = iso => new Date(iso).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
async function ownerEmail(bizId) {
  try { const w = await db.one('workspaces', `business_id=${db.eq(bizId)}&select=doc`); return Object.values(w?.doc?.people || {}).find(p => p.access === 'owner')?.email || ''; }
  catch { return ''; }
}

async function applySubscription(sub) {
  const biz = await findBusiness({ subId: sub.id, bizId: sub.metadata?.business_id, customer: idOf(sub.customer) });
  if (!biz) return;
  const plan = planForPrice(sub.items?.data?.[0]?.price?.id);
  const ended = ['canceled', 'incomplete_expired', 'unpaid'].includes(sub.status);
  const next = {
    stripe_subscription_id: sub.id, subscription_status: sub.status, plan_id: ended || !plan ? 'free' : plan.id,
    // newer Stripe API versions keep the period end on the subscription item instead
    // when the owner has cancelled: the date the plan ends (null if it renews)
    cancel_at: ended ? null : (() => { const t = sub.cancel_at || (sub.cancel_at_period_end ? (sub.current_period_end || sub.items?.data?.[0]?.current_period_end) : null); return t ? new Date(t * 1000).toISOString() : null; })(),
    current_period_end: (() => { const t = sub.current_period_end || sub.items?.data?.[0]?.current_period_end; return t ? new Date(t * 1000).toISOString() : null; })(),
  };
  await db.update('businesses', `id=${db.eq(biz.id)}`, next);
  await notifyPlanChange(biz, next, sub);
}

// Operator emails: a business started paying, changed plan, cancelled, resumed, or its plan ended.
async function notifyPlanChange(before, after, sub) {
  const was = planById(before.plan_id), now = planById(after.plan_id);
  const paidBefore = before.plan_id !== 'free', paidNow = after.plan_id !== 'free';
  const who = async () => { const e = await ownerEmail(before.id); return e ? `Owner: ${e}` : ''; };
  if (!paidBefore && paidNow) {
    if (await firstTime(`notify:upgrade:${sub.id}`))
      await notifyAdmins('upgrade', `New paid plan: ${before.name} → ${now.name}`, [`${before.name} upgraded to ${now.name} (${usd(now.price)}).`, '', await who(), `Subscription status: ${after.subscription_status}`]);
  } else if (paidBefore && !paidNow) {
    if (await firstTime(`notify:ended:${sub.id}`))
      await notifyAdmins('ended', `Plan ended: ${before.name}`, [`${before.name}’s ${was.name} plan has ended. They’re back on Free.`, '', await who(), `Stripe status: ${after.subscription_status}`]);
  } else if (paidBefore && paidNow && was.id !== now.id) {
    await notifyAdmins('plan-change', `Plan change: ${before.name} → ${now.name}`, [`${before.name} switched from ${was.name} (${usd(was.price)}) to ${now.name} (${usd(now.price)}).`, '', await who()]);
  }
  if (paidNow && !before.cancel_at && after.cancel_at)
    await notifyAdmins('cancel', `Cancellation: ${before.name}`, [`${before.name} cancelled their ${now.name} plan (${usd(now.price)}).`, `It stays active until ${day(after.cancel_at)}.`, '', await who()]);
  else if (paidNow && before.cancel_at && !after.cancel_at)
    await notifyAdmins('resume', `Resumed: ${before.name}`, [`${before.name} resumed their ${now.name} plan — it will renew as normal.`, '', await who()]);
}

// --- GA4 revenue events
function invoicePlan(inv, biz) {
  const lines = inv.lines?.data || [];
  for (const l of [...lines].reverse()) {
    const p = planForPrice(l.price?.id || l.pricing?.price_details?.price || l.plan?.id);
    if (p && Number(l.amount) > 0) return p;
  }
  for (const l of lines) { const p = planForPrice(l.price?.id || l.pricing?.price_details?.price || l.plan?.id); if (p) return p; }
  return biz.plan_id !== 'free' ? planById(biz.plan_id) : null;
}
async function onInvoicePaid(inv) {
  const cents = Number(inv.amount_paid) || 0;
  if (cents <= 0) { console.log('[ga4] purchase skipped: nothing was charged on this invoice'); return; }
  const subId = idOf(inv.subscription) || idOf(inv.parent?.subscription_details?.subscription);
  const biz = await findBusiness({ subId, bizId: inv.subscription_details?.metadata?.business_id || inv.parent?.subscription_details?.metadata?.business_id, customer: idOf(inv.customer) });
  if (!biz) { console.log('[ga4] purchase skipped: no DaySpear business for this invoice'); return; }
  await sendPurchase(biz, { invoiceId: inv.id, cents, currency: inv.currency, plan: invoicePlan(inv, biz), reason: inv.billing_reason });
}
async function onChargeRefunded(ch, prev) {
  // charge.refunded carries the running total; previous_attributes says what it was before this refund
  const cents = (Number(ch.amount_refunded) || 0) - (Number(prev?.amount_refunded) || 0);
  if (cents <= 0) return;
  let invoiceId = idOf(ch.invoice);
  // Newer Stripe API versions dropped charge.invoice; the API version this code requests still has it.
  if (!invoiceId && ch.id && stripeEnabled()) { try { invoiceId = idOf((await stripe('GET', `/charges/${ch.id}`)).invoice); } catch { /* logged by stripe() */ } }
  if (!invoiceId) { console.log('[ga4] refund skipped: this charge isn’t from a DaySpear invoice'); return; }
  const biz = await findBusiness({ customer: idOf(ch.customer) });
  if (!biz) { console.log('[ga4] refund skipped: no DaySpear business for this charge'); return; }
  await sendRefund(biz, { invoiceId, cents, currency: ch.currency });
}
