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
