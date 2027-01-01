# Asc3end

A Vite + React fitness/nutrition app with Supabase auth + storage, a Claude-powered coach proxied
through a Vercel serverless function, and a Stripe subscription paywall.

## Stack
- `src/App.jsx` — the app shell: auth, data loading/saving, routing between tabs
- `src/pages/` — one file per screen (Dashboard, Train, Coach, Nutrition, Profile, Pricing, …)
- `src/components/` — UI shared across screens (muscle readiness map, exercise figures, paywall)
- `src/lib/` — non-UI logic (Claude client, coach prompts, workout/nutrition helpers, storage keys)
- `src/lib/supabase.js` / `src/lib/storage.js` — Supabase client + per-user key/value storage
- `src/AuthScreen.jsx` — login/signup
- `api/claude.js` — proxies Claude API calls (keeps the Anthropic key server-side, requires a
  signed-in user, and enforces the Premium paywall for gated features)
- `api/create-checkout-session.js` / `api/create-portal-session.js` / `api/stripe-webhook.js` —
  Stripe Checkout + Billing Portal + the webhook that actually activates/deactivates subscriptions
- `lib/stripe.js` / `lib/supabaseAdmin.js` — server-only helpers (never imported from `src/`)

## Local development
```
npm install
cp .env.example .env.local   # then fill in real values (see below)
npm run dev
```
Note: `npm run dev` (plain Vite) does **not** run the `/api` serverless functions — Coach, the food
scanner, and the Stripe endpoints will 404 locally. Use `vercel dev` (requires `vercel login`) to
exercise those, or just test against the deployed Vercel URL.

## One-time setup
1. **Supabase**: create a project, run the SQL below in the SQL Editor, and fill in
   `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` / `SUPABASE_SERVICE_ROLE_KEY` in `.env.local`.
2. **Anthropic**: get a key at console.anthropic.com, set `ANTHROPIC_API_KEY`.
   **Food search**: get a free USDA FoodData Central key at https://fdc.nal.usda.gov/api-key-signup
   and set `USDA_FDC_API_KEY` (server-side only). Open Food Facts needs no key.
3. **Stripe**: set `STRIPE_SECRET_KEY` (test or live), then run `node scripts/setup-stripe.mjs` to
   create the Premium product/price and print `STRIPE_PRICE_ID` to add to your env. After deploying,
   create a webhook endpoint in the Stripe Dashboard (Developers > Webhooks) pointing at
   `https://<your-domain>/api/stripe-webhook`, subscribed to `checkout.session.completed`,
   `customer.subscription.created`, `customer.subscription.updated`, and
   `customer.subscription.deleted` — then copy its signing secret into `STRIPE_WEBHOOK_SECRET`.
4. **Deploy**: push to GitHub, import into Vercel, and set every variable from `.env.example` in
   the Vercel project's Environment Variables (Vercel auto-detects the `/api` folder).

### `user_data` table (per-user key/value storage)
```sql
create table user_data (
  user_id uuid references auth.users not null,
  key text not null,
  value jsonb not null,
  updated_at timestamptz default now(),
  primary key (user_id, key)
);
alter table user_data enable row level security;
create policy "Users manage their own data" on user_data
  for all using (auth.uid() = user_id);
```

### `subscriptions` table (Stripe billing state)
Only the webhook (using `SUPABASE_SERVICE_ROLE_KEY`, which bypasses RLS) ever writes to this table —
users can only read their own row, never set themselves as subscribed from the client.
```sql
create table subscriptions (
  user_id uuid references auth.users primary key,
  stripe_customer_id text,
  stripe_subscription_id text,
  status text not null default 'inactive',
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  plan text,
  updated_at timestamptz default now()
);
alter table subscriptions enable row level security;
create policy "Users can read their own subscription" on subscriptions
  for select using (auth.uid() = user_id);
```
If you already have this table from before `cancel_at_period_end`/`plan` existed, add them with:
```sql
alter table subscriptions add column if not exists cancel_at_period_end boolean not null default false;
alter table subscriptions add column if not exists plan text;
```
`cancel_at_period_end` and `plan` feed `src/lib/subscription.js`'s `computeSubscriptionState` — see
that file for the full authoritative entitlement model (free / demo / paid / loading / error) that
every premium-gated part of the app now derives from, instead of ad hoc `status === "active"`
checks scattered around.

### `feature_usage_monthly` table (Free-plan monthly Coach/Meals allowance)
The Free plan includes `FREE_MONTHLY_LIMIT` (5) Coach messages and 5 Meals Near You searches
**per calendar month** — a standing allowance, not a trial: the Free plan itself never expires and
never requires a card. Same pattern as `subscriptions` — only the server (via
`SUPABASE_SERVICE_ROLE_KEY`, see `lib/monthlyUsage.js`) writes to this; users can only read their
own rows, so they can't reset their own count from the client. Scoped by an explicit `month`
column (`"YYYY-MM"`, UTC) so a new month is a distinct row with no cron job or explicit reset step
required.
```sql
create table feature_usage_monthly (
  user_id uuid references auth.users not null,
  feature text not null,
  month text not null,
  count int not null default 0,
  updated_at timestamptz default now(),
  primary key (user_id, feature, month)
);
alter table feature_usage_monthly enable row level security;
create policy "Users can read their own usage" on feature_usage_monthly
  for select using (auth.uid() = user_id);
```
Supersedes the earlier `feature_usage` table (a lifetime, never-resetting counter) — if that table
exists from before this change, it's no longer read or written anywhere and can be dropped once
you've confirmed nothing else depends on it: `drop table if exists feature_usage;`.

### `analytics_events` table (lightweight product analytics)
Written directly from the client — the RLS policy only allows a user to insert rows with their own
`user_id` (no update/delete/select policy, since nothing in-app reads these back). Query from the
Supabase SQL editor or a dashboard tool when you want to look at product usage.
```sql
create table analytics_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users not null,
  name text not null,
  props jsonb not null default '{}',
  created_at timestamptz default now()
);
alter table analytics_events enable row level security;
create policy "Users can insert their own events" on analytics_events
  for insert with check (auth.uid() = user_id);
```
Logged from `src/lib/analytics.js`'s `logEvent(name, props)`, fire-and-forget so a failed or slow
write never blocks a real user action. `EVENT_NAMES` in that file is the authoritative, typed
catalog of every event the app emits and what props each carries — `logEvent()` silently no-ops
(dev-only console warning) on any name not in that set, and strips any prop that looks sensitive
(an email-shaped string, a key like `email`/`token`/`*name`, or a nested object) before the row
ever leaves the browser, so a future call site can't accidentally leak PII into analytics even by
mistake. Currently instrumented: `signup_completed`, `onboarding_completed`, `plan_generated`,
`plan_activated`, `plan_edited`, `workout_started`, `first_set_logged`, `workout_completed`,
`coach_message_sent`, `food_logged`, `paywall_viewed`, `checkout_started`, `checkout_failed`,
`subscription_activated`.

### `rate_limits` table + `increment_rate_limit` function (server-side rate limiting)
Only ever touched by API routes using `SUPABASE_SERVICE_ROLE_KEY` (via `lib/rateLimit.js`) — no
client policies, since nothing in the browser should read or write this. Fixed-window counters:
each `(user_id, endpoint, window_start)` triple is one row, incremented atomically by the RPC
function (a plain supabase-js `.upsert()` can't express "increment the existing value").
**Confirmed missing from the live production database as of this audit** — `checkRateLimit()`
fails open (see its own doc comment), so every rate-limited endpoint (checkout session creation,
billing portal creation) has been running with NO actual rate limit enforced until this is applied.
Not a data-safety issue (nothing is corrupted or exposed), but it is a live abuse-prevention gap —
apply this in the Supabase SQL Editor before or shortly after launch. Written idempotently (safe to
re-run) so applying it again later if this table already exists from a partial prior attempt is a
no-op rather than an error.
```sql
create table if not exists rate_limits (
  user_id uuid not null,
  endpoint text not null,
  window_start timestamptz not null,
  count int not null default 1,
  primary key (user_id, endpoint, window_start)
);
alter table rate_limits enable row level security;
-- no policies — service_role bypasses RLS entirely, and nothing else should touch this table.

create or replace function increment_rate_limit(p_user_id uuid, p_endpoint text, p_window_start timestamptz)
returns int
language plpgsql
security definer
as $$
declare
  new_count int;
begin
  insert into rate_limits (user_id, endpoint, window_start, count)
  values (p_user_id, p_endpoint, p_window_start, 1)
  on conflict (user_id, endpoint, window_start)
  do update set count = rate_limits.count + 1
  returning count into new_count;
  return new_count;
end;
$$;
```
Old rows are never automatically deleted — harmless (each is tiny, and window_start naturally
ages out of relevance), but if it ever matters, a scheduled `delete from rate_limits where
window_start < now() - interval '1 day'` is enough.

### `processed_webhook_events` table (Stripe webhook idempotency)
Stripe can and does redeliver the same event (retries on a slow response, network blips). Every
event id is inserted here before processing; a primary-key conflict means "already handled this
one" and the handler short-circuits instead of reprocessing.
```sql
create table processed_webhook_events (
  event_id text primary key,
  event_type text,
  processed_at timestamptz default now()
);
alter table processed_webhook_events enable row level security;
-- no policies — service_role only.
```

### `feedback` table (beta bug reports, feature requests, ratings)
Same trust model as `analytics_events`: users can insert their own rows and nothing else — no
select/update/delete policy, so feedback is admin-protected by construction (readable only via
the Supabase SQL editor or a future admin tool using the service-role key, never by any signed-in
user, including the one who submitted it).
The schema lives in [`supabase/migrations/20261023000000_create_feedback_table.sql`](supabase/migrations/20261023000000_create_feedback_table.sql) — paste the whole file into the Supabase SQL editor
(it is safe to re-run).
Submitted from Profile > Send Feedback via `src/lib/feedback.js`'s `submitFeedback()`, which
validates type/length/rating client-side before writing (defense in depth — the same constraints
are enforced in the schema via `check` constraints in the migration). Query from the Supabase SQL editor:
`select * from feedback order by created_at desc;`.

## Launch-configuration check
`npm run check-launch-config` (`scripts/check-launch-config.mjs`) reports which required env vars
are set — never their values, just presence — grouped into CRITICAL (app is broken without them),
RECOMMENDED (app runs, but not launch-ready), and OPTIONAL. Exits non-zero only if a CRITICAL var
is missing, so it's safe to wire into a pre-deploy step later without blocking on things like
`VITE_SENTRY_DSN` that are genuinely optional.

## Nutrition targets — one canonical source
`src/lib/nutritionMath.js`'s `getNutritionTargets(profile)` is the ONLY function Home, Food,
Profile & Settings, and the Coach system prompt call for "what are this athlete's daily targets" —
never `computeTargets()` directly, and never a cached `profile.targets` field (removed; the old
design stored a calculated-targets snapshot on the profile that could silently drift from a fresh
calculation the moment the profile changed through any path that didn't also refresh it — that
drift was a real, reported bug: Settings showing one set of numbers, Home/Food showing another,
for the same profile). Recomputing fresh every time from live profile fields makes that class of
bug structurally impossible.

Returns `{ calories, protein, carbs, fat, source: "calculated" | "manual" }` — `source` reflects
whether `profile.macroOverride` is set. A manual override is saved via `POST
/api/save-nutrition-targets` (bearer-token-authenticated, rate-limited, validates ranges
server-side via `validateMacroOverride()` in `src/lib/validation.js` before writing) rather than a
direct client write — a modified client sending negative calories or a six-figure protein target
is rejected before it's ever stored, not silently "cleaned" into a 0 or accepted as-is.

## Admin metrics
`/api/admin-metrics` returns aggregate product metrics (user count, signups, subscriptions by
status, workouts completed, feedback counts) — authorized entirely server-side against
`ADMIN_EMAILS` (a comma-separated allowlist env var), not by the in-app view being hard to find.
Anyone whose verified Supabase auth email isn't on that list gets a 403, same as any other
privileged endpoint in this app. Leave `ADMIN_EMAILS` unset to disable the endpoint entirely.

View it by signing in with an allowlisted email and appending `?admin=1` to the app URL. There's
no nav-bar link to it on purpose (no reason to surface it to regular users), but that's a
convenience, not the security boundary — the server-side email check is.

## Owner access (free Asc3end+ for you)
Every email in `ADMIN_EMAILS` also gets full Asc3end+ (Coach, Meals Near You, food scanner) with
no monthly caps and no Stripe subscription. The check is server-side in `api/claude.js` against
the caller's verified Supabase auth email (`lib/adminAccess.js`); `/api/usage` returns
`owner: true` so the app shows "Asc3end+ Owner Access" instead of the paywall. The per-minute
rate limit still applies. To set it up: Vercel → Project → Settings → Environment Variables →
add `ADMIN_EMAILS` (comma-separated, e.g. `you@example.com`) for Production, then redeploy.

To comp someone else without making them an admin, put their sign-in email in `PREMIUM_EMAILS`
instead (same format). They get the same uncapped Asc3end+ ("Asc3end+ Complimentary Access") but
never the owner-only `/api/admin-metrics`.

## Paywall
Free (no card required, never expires): unlimited workout logging, unlimited nutrition tracking
(manual entry + quick add + AI macro estimate), progress analytics, and `FREE_MONTHLY_LIMITS` (in
`src/lib/entitlements.js`: 5 AI Coach messages + 2 Meals Near You searches) **per calendar month**.
Asc3end+ ($9.99/mo or $79.99/yr): everything in Free, plus Coach, Meals Near You and the food
scanner (photo/barcode) up to the `PLUS_MONTHLY_LIMITS` fair-use caps (300 coach messages, 30 meal
searches and 300 scans a month). The scanner has no Free-plan allowance at all.

This is a standing monthly allowance, not a trial — never describe it as one. The Free plan itself
never expires and never asks for a card; only choosing to upgrade to Asc3end+ involves payment. The
allowance resets automatically every calendar month (see `feature_usage_monthly` above) with no
cron job or manual reset needed. Don't call the Asc3end+ allowance "unlimited" in copy: it's a hard
cap, so the numbers are shown instead. Every account is also subject to the per-minute rate limit
in `lib/rateLimit.js`.

## AI cost controls
`lib/anthropicRequest.js` rebuilds every request before it goes to Anthropic. Besides validation:
- The server picks the model (`ALLOWED_MODEL`); clients no longer choose it.
- The Coach system prompt is sent as two blocks (`buildCoachSystem` in `src/lib/coachPrompts.js`):
  the shared instructions and exercise list, marked for prompt caching, then the athlete's details.
  Keep anything per-athlete or per-request out of the first block or the cache stops hitting.
- Multi-turn Coach chats also cache the conversation so far, and long chats are trimmed to roughly
  the last 12–19 messages in steps (`trimHistory`) so the cached history stays reusable.
- `api/claude.js` logs token counts per call (`claude usage` in the Vercel logs, no content). A
  working cache shows `cacheRead` above 0 on the second and later coach messages.

Gating happens in two places, both required — hiding a button in the UI alone would not stop
someone from calling the API directly:
- **Frontend**: `App.jsx` loads `isPremium` and `usage` (`{ coach, meals }` counts for the current
  month from `/api/usage`) and passes them to `Coach`/`Nutrition`, which show remaining monthly
  uses and swap in the `Paywall` once exhausted.
- **Backend**: `api/claude.js` is the real enforcement — it checks the caller's `subscriptions` row
  for `scanner` (always Asc3end+), and checks + increments `feature_usage_monthly` for
  `coach`/`meals` (free up to the monthly limit, then Asc3end+) before proxying to Anthropic.

## Error monitoring
`src/lib/errorMonitoring.js` is a small Sentry-shaped abstraction (`initErrorMonitoring`,
`captureException`, `captureMessage`) — the rest of the app never imports `@sentry/react`
directly. With no `VITE_SENTRY_DSN` set, every call degrades to a console log and the app works
exactly as before; Rollup tree-shakes `@sentry/react` out of the build entirely in that case (it's
only ever reached via a dynamic `import()` behind an `if (dsn)` check), so a Sentry-free deploy
ships zero extra bytes for it. `ErrorBoundary.jsx` wraps the app in `main.jsx` and shows a themed
"Something went wrong — Reload" screen instead of a blank page on a render error; `main.jsx` also
wires `window.onerror`/`unhandledrejection` for errors outside React's render (event handlers,
async code) that a boundary can't catch.

**Important**: Vite inlines `import.meta.env.VITE_SENTRY_DSN` at *build* time, not runtime — adding
the env var in Vercel only takes effect starting from the next build/deploy after you add it, not
by itself.

## Optional
Add simple per-user rate limiting in `api/claude.js` so one heavy user can't run up the app's bill.
