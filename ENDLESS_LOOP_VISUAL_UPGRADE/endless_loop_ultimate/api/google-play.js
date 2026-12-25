import { google } from 'googleapis';

let publisherClient;
function getPublisher() {
  if (publisherClient) return publisherClient;
  const raw = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new Error('Google Play verification is not configured on the server.');
  let credentials;
  try { credentials = JSON.parse(raw); }
  catch { throw new Error('GOOGLE_PLAY_SERVICE_ACCOUNT_JSON must contain valid service-account JSON.'); }
  const auth = new google.auth.GoogleAuth({
    credentials,
    scopes: ['https://www.googleapis.com/auth/androidpublisher']
  });
  publisherClient = google.androidpublisher({ version: 'v3', auth });
  return publisherClient;
}
function packageName() {
  const value = String(process.env.GOOGLE_PLAY_PACKAGE_NAME || '');
  if (!value) throw new Error('GOOGLE_PLAY_PACKAGE_NAME is not configured.');
  return value;
}
export async function verifyPlayPurchase({ productId, purchaseToken }) {
  const api = getPublisher();
  const response = await api.purchases.products.get({
    packageName: packageName(), productId, token: purchaseToken
  });
  return response.data;
}
export async function acknowledgePlayPurchase({ productId, purchaseToken, acknowledgementState }) {
  if (Number(acknowledgementState) === 1) return;
  const api = getPublisher();
  await api.purchases.products.acknowledge({
    packageName: packageName(), productId, token: purchaseToken,
    requestBody: {}
  });
}
export async function consumePlayPurchase({ productId, purchaseToken, consumptionState }) {
  if (Number(consumptionState) === 1) return;
  const api = getPublisher();
  await api.purchases.products.consume({
    packageName: packageName(), productId, token: purchaseToken
  });
}
