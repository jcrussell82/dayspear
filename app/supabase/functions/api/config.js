// Settings for the `api` Edge Function. Secrets are set with `supabase secrets set`
// (or in the Supabase dashboard) and never reach the browser.
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase automatically.
const env = (k, d = '') => (Deno.env.get(k) ?? d).trim();

export const config = {
  supabaseUrl: env('SUPABASE_URL').replace(/\/$/, ''),
  // Provided by Supabase. If your project only has the newer keys and this is empty,
  // add your secret key (sb_secret_...) as the function secret DAYSPEAR_SECRET_KEY.
  serviceKey: env('SUPABASE_SERVICE_ROLE_KEY') || env('DAYSPEAR_SECRET_KEY'),
  // The public site address (GitHub Pages / your domain). Invite links and Stripe return pages use it.
  appUrl: env('APP_URL', 'http://localhost:5173').replace(/\/$/, ''),
  // Sites allowed to call this function from a browser (comma-separated). Defaults to APP_URL.
  allowedOrigins: env('ALLOWED_ORIGINS', env('APP_URL', 'http://localhost:5173')).split(',').map(s => s.trim().replace(/\/$/, '')).filter(Boolean),
  // Set to "true" only after turning on phone sign-in (Twilio) in Supabase Auth.
  sms: env('SMS_ENABLED') === 'true',
  // DaySpear operators who can open the #admin dashboard (comma-separated sign-in emails).
  adminEmails: env('ADMIN_EMAILS').toLowerCase().split(',').map(s => s.trim()).filter(Boolean),
  // Email those addresses about new sign-ups, paid plans and cancellations. ADMIN_NOTIFY=off stops them.
  adminNotify: env('ADMIN_NOTIFY').toLowerCase() !== 'off',
  email: { resendKey: env('RESEND_API_KEY'), from: env('EMAIL_FROM', 'DaySpear <no-reply@example.com>'), contact: env('CONTACT_EMAIL') },
  // Google Analytics 4 (Measurement Protocol): counts one `sign_up` per new account in the
  // DaySpear GA4 property. Both blank → nothing is sent. The API secret is created in
  // GA Admin › Data streams › (DaySpear web stream) › Measurement Protocol API secrets.
  ga4: {
    measurementId: env('GA4_MEASUREMENT_ID'),
    apiSecret: env('GA4_API_SECRET'),
    debug: env('GA4_DEBUG') === 'true', // also log Google's validation result for each sign-up
    base: env('GA4_MP_BASE', 'https://www.google-analytics.com').replace(/\/$/, ''), // only changed in automated tests
  },
  stripe: {
    secretKey: env('STRIPE_SECRET_KEY'),
    webhookSecret: env('STRIPE_WEBHOOK_SECRET'),
    allowLive: env('ALLOW_LIVE_PAYMENTS') === 'true',
    apiBase: env('STRIPE_API_BASE', 'https://api.stripe.com'), // only changed in automated tests
    prices: { STRIPE_PRICE_TEAM: env('STRIPE_PRICE_TEAM'), STRIPE_PRICE_BUSINESS: env('STRIPE_PRICE_BUSINESS') },
    // "true" once Terms of Service are live and their URL is set in Stripe (Settings › Public details):
    // Checkout then asks the customer to agree to them before paying.
    requireTerms: env('STRIPE_REQUIRE_TERMS') === 'true',
  },
};

// Live Stripe keys (secret sk_live_ or restricted rk_live_) are refused unless ALLOW_LIVE_PAYMENTS=true.
const isLiveKey = k => /^(sk|rk)_live_/.test(k);
if (isLiveKey(config.stripe.secretKey) && !config.stripe.allowLive) {
  console.error('[config] A live Stripe key is set but ALLOW_LIVE_PAYMENTS is not "true" — payments stay off.');
  config.stripe.secretKey = '';
}
export const stripeEnabled = () => Boolean(config.stripe.secretKey);
export const stripeMode = () => (isLiveKey(config.stripe.secretKey) ? 'live' : config.stripe.secretKey ? 'test' : 'off');
export const emailEnabled = () => Boolean(config.email.resendKey);
