# Endless Loop Maze API — V2 foundation

Separate API for player accounts and cloud saves. The existing game client and V1 remain unchanged until this API is deployed and smoke-tested.

## Included
- Email/password registration and sign-in with bcrypt password hashes.
- 15-minute access tokens and rotating, hashed 30-day refresh tokens.
- Sign-out revokes the refresh session.
- Authenticated cloud save read/write (64 KB maximum, JSON object only).
- Public announcements endpoint.
- Rate-limited account endpoints, Helmet headers and explicit CORS allow-list.
- PostgreSQL schema for players, saves, sessions, announcements, payment ledger and server-controlled entitlements.
- Razorpay test-mode checkout API with server-side order creation, captured-payment verification, signed webhook processing and idempotent entitlement grants.
- Player entitlement lookup for purchase restoration.

## Required environment
- DATABASE_URL: Neon PostgreSQL connection string (keep private).
- JWT_SECRET: random secret, at least 32 characters.
- CLIENT_ORIGINS: comma-separated trusted web origins. Capacitor localhost origins are already allowed.
- NODE_ENV=production.

## Deploy
Create a separate Render Web Service from this repository with root directory
ENDLESS_LOOP_VISUAL_UPGRADE/endless_loop_ultimate/api, build command npm install,
start command npm start, and health check path /health. Add the environment variables above.
The service runs the idempotent schema on startup.

## API
- GET /health
- POST /v1/auth/register — { email, password, displayName? }
- POST /v1/auth/login — { email, password }
- POST /v1/auth/refresh — { refreshToken } (rotates token)
- POST /v1/auth/logout — { refreshToken }
- GET /v1/auth/me — Bearer access token
- GET /v1/player/save — Bearer access token
- PUT /v1/player/save — { save: { ... } }, Bearer access token
- GET /v1/announcements

## Not yet enabled
No admin account is created by public signup. Admin routes, password-reset email delivery,
Live checkout remains deliberately disabled. Razorpay test credentials and webhook secret must be configured in Render before testing; catalogue products remain inactive until pricing is approved. The game UI now opens the account-based Razorpay checkout flow when configured.
Store catalogue entries remain inactive and cannot accept payments.

## Razorpay test-mode setup
Set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET` in the Render API service environment. Keep `RAZORPAY_LIVE_ENABLED` unset. Configure the webhook endpoint at `/v1/payments/razorpay/webhook` for `payment.captured`.

Payment endpoints:
- `GET /v1/payments/razorpay/status`
- `POST /v1/payments/razorpay/orders` — authenticated
- `POST /v1/payments/razorpay/verify` — authenticated
- `POST /v1/payments/razorpay/webhook` — signed webhook
- `GET /v1/player/entitlements` — authenticated

Products are seeded inactive. Do not activate them or enable live payments until the owner approves final pricing and confirms applicable tax/compliance requirements. A successful checkout is not trusted until the backend confirms the captured payment with Razorpay.
