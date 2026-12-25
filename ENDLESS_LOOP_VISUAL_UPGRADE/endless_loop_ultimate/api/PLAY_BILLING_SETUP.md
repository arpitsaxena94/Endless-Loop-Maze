# Google Play Billing setup

This integration is intentionally disabled until the matching Play Console products and server credentials are configured.

## App identity

- Android application ID: `com.arpit.endlessloop`
- API package setting: `GOOGLE_PLAY_PACKAGE_NAME=com.arpit.endlessloop`

## One-time products

Create these as one-time in-app products in Play Console. The IDs are case-sensitive.

| Product ID | Type | Suggested title | Suggested price |
|---|---|---|---:|
| `premium_lifetime` | Non-consumable | Premium Edition | INR 149 |
| `whisper_hints_10` | Consumable | 10 Whisper Hints | INR 39 |

The suggested titles and prices are not applied to Play Console automatically. The Play Console listing is authoritative.

## Server credentials

1. Link a Google Cloud project to the Play Console developer account under API access.
2. Create a dedicated service account for the Android Publisher API and grant only the Play Console permissions needed to view/verify orders and manage purchases.
3. Add that service account to the Play Console account with the required app access.
4. Create a JSON key and store it securely. Never commit the JSON key to Git.
5. In the Render API service, set:
   - `GOOGLE_PLAY_PACKAGE_NAME` = `com.arpit.endlessloop`
   - `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` = the complete service-account JSON document
6. Redeploy the API after setting the secret.

The API verifies every purchase token against the Google Play Developer API before writing an entitlement. The Android client only calls `transaction.finish()` after the API confirms the purchase. Premium is acknowledged; hint packs are consumed so they can be purchased again.

## Test checklist

- Add license testers in Play Console.
- Upload a signed build to an internal testing track and install it from the Play Store testing link.
- Sign in to an Endless Loop player account before purchasing.
- Test Premium Edition and confirm the server entitlement becomes true.
- Test the hint pack and confirm exactly 10 credits are added once.
- Repeat the verification request with the same purchase token and confirm credits are not duplicated.
- Test Restore purchases and account sign-in on a second device.

Do not publish or activate products until the listing details, taxes, and test purchase flow have been reviewed.
