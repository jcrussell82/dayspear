-- Anonymous Google Analytics IDs captured at sign-up (from the public site's _ga cookies), so
-- later Stripe payments and refunds can be reported to the DaySpear GA4 property against the
-- visit — and ad click — that brought the business in. Not personal details: random IDs only.
-- Null when the visitor's browser had no GA cookie (blocked, opted out, or never saw a public page).
alter table public.businesses add column if not exists ga_client_id  text;
alter table public.businesses add column if not exists ga_session_id text;
