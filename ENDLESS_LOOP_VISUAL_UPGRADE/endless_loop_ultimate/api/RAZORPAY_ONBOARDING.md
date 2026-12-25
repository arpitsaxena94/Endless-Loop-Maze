# Razorpay onboarding — Endless Loop Maze V2

Status: merchant account not yet created. Payments remain disabled.

## Account setup
1. Create a Razorpay account at https://razorpay.com and verify the email/mobile.
2. Choose the truthful legal/business type in the onboarding flow (individual/unregistered business, proprietorship, partnership/LLP, or company). Do not select a type just to bypass document checks.
3. Add the Endless Loop Maze app/site details when requested. If the public app URL is not ready, follow Razorpay's current "add later" option where offered.
4. Complete CKYC/DigiLocker or the fallback identity verification requested by Razorpay.
5. Add the eligible settlement bank account and complete verification.
6. Submit KYC and wait until the dashboard shows the account is activated for live payments.

## Prepare before starting
- PAN and identity/address verification details for the actual account holder/signatory.
- Settlement bank account number and IFSC.
- Business proof and authority documents only as required for the selected legal type.
- App/site URL and a clear description of the digital game products.
- Refund, support, privacy and terms pages/policies for review.

Requirements vary by legal type and may change. GST is not universally required for every onboarding route; absence of a GSTIN does not remove any tax obligations that apply to the seller. Follow the dashboard's exact checklist and obtain tax advice if unsure.

## Developer integration sequence
- Use Razorpay Test Mode keys first; never commit keys to Git.
- Store RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET as Render environment secrets.
- Create orders only on the server using fixed product IDs and server-owned prices.
- Verify checkout signatures on the server using the secret; never trust client-side success alone.
- Persist payment/order IDs with a unique constraint and make fulfillment idempotent.
- Activate entitlements only after verified payment; record refunds/chargebacks and revoke access where appropriate.
- Keep Live Mode disabled until KYC activation, policy review, tax/refund terms and end-to-end test completion.

## Current V2 catalogue (proposed, not approved)
- premium_lifetime — ₹149 one-time
- whisper_hints_10 — ₹39 one-time

No live charges or purchase unlocks are enabled by this document.


## Implemented API routes
- `GET /v1/payments/razorpay/status` — reports configuration and test/live mode.
- `POST /v1/payments/razorpay/orders` — authenticated; creates orders only for active allowlisted products.
- `POST /v1/payments/razorpay/verify` — authenticated; verifies checkout HMAC and confirms the captured payment with Razorpay before granting entitlement.
- `POST /v1/payments/razorpay/webhook` — validates the raw-body webhook HMAC and idempotently processes `payment.captured`.
- `GET /v1/player/entitlements` — authenticated list of server-granted entitlements.

## Render environment variables
Set these only in the API service's secret environment settings:
- `RAZORPAY_KEY_ID` — Test Mode key ID initially.
- `RAZORPAY_KEY_SECRET` — matching Test Mode secret.
- `RAZORPAY_WEBHOOK_SECRET` — a dedicated webhook secret configured in Razorpay.
- Leave `RAZORPAY_LIVE_ENABLED` unset or set to `false`. The implementation currently rejects live-mode order creation even if this flag is set; a separate launch review/code change is required.

Configure the webhook URL as `https://<your-api-domain>/v1/payments/razorpay/webhook` and subscribe to `payment.captured`.

The catalogue rows remain inactive by default. Activate a product only after confirming its final title and price in the admin catalogue. No live mode, product activation, API credentials, or deployment has been performed by this code change.
