import { Capacitor } from '@capacitor/core';
import { store, ProductType, Platform, LogLevel } from 'capacitor-plugin-cdv-purchase';

const API = 'https://endless-loop-maze-v2-api.onrender.com';
const PRODUCT_IDS = {
  premium_lifetime: ProductType.NON_CONSUMABLE,
  whisper_hints_10: ProductType.CONSUMABLE,
};
let initialized = false;
let initializing = null;

function status(message) {
  const el = document.getElementById('storeStatus');
  if (el) el.textContent = message;
}
function session() {
  return window.endlessLoopGetSession?.() || null;
}
async function api(path, options = {}) {
  if (typeof window.endlessLoopApiRequest !== 'function') throw new Error('Player account service is not ready.');
  return window.endlessLoopApiRequest(path, options, true);
}
async function refreshEntitlements() {
  const data = await api('/v1/billing/entitlements');
  const premium = data.premium ? 'Premium unlocked' : 'Premium not owned';
  status(`${premium} · Whisper hints: ${data.hintCredits}`);
  return data;
}
async function processApproved(transaction) {
  const productId = transaction.products?.[0]?.id;
  const purchaseToken = transaction.purchaseId;
  if (!PRODUCT_IDS[productId] || typeof purchaseToken !== 'string' || purchaseToken.length < 20) {
    status('Google Play purchase received, but its verification details are unavailable. Please contact support; do not reinstall.');
    return;
  }
  if (!session()?.accessToken) {
    status('Purchase is pending verification. Sign in to your player account, then tap Restore purchases.');
    return;
  }
  status('Purchase received. Verifying securely with Google Play…');
  try {
    await api('/v1/billing/google-play/verify', {
      method: 'POST',
      body: JSON.stringify({ productId, purchaseToken }),
    });
    // The server grants entitlements only after Developer API verification.
    // finish() acknowledges non-consumables and consumes consumable hint packs.
    await transaction.finish();
    await refreshEntitlements();
  } catch (error) {
    status('Verification is not complete yet: ' + (error?.message || 'network error') + '. Keep the app installed and retry Restore purchases.');
  }
}
async function initializeBilling() {
  if (initialized) return;
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') {
    status('Google Play purchases are available in the Android app only.');
    return;
  }
  if (initializing) return initializing;
  initializing = (async () => {
    store.verbosity = LogLevel.ERROR;
    store.register([
      { id: 'premium_lifetime', type: ProductType.NON_CONSUMABLE, platform: Platform.GOOGLE_PLAY },
      { id: 'whisper_hints_10', type: ProductType.CONSUMABLE, platform: Platform.GOOGLE_PLAY },
    ]);
    store.when()
      .productUpdated(product => {
        if (product.id === 'premium_lifetime' || product.id === 'whisper_hints_10') {
          const card = document.querySelector(`[data-store-action="${product.id === 'premium_lifetime' ? 'premium' : 'hints'}"]`);
          if (card && product.getOffer()?.pricing?.price) card.textContent = 'Buy · ' + product.getOffer().pricing.price;
        }
      })
      .approved(transaction => { void processApproved(transaction); })
      .cancelled(() => status('Purchase cancelled. No charge was completed.'))
      .finished(() => { void refreshEntitlements().catch(() => {}); });
    await store.initialize([Platform.GOOGLE_PLAY]);
    initialized = true;
    status('Google Play Billing connected. Sign in before purchasing so your entitlement is linked to your account.');
    if (session()?.accessToken) await refreshEntitlements().catch(error => status(error.message));
  })();
  try { await initializing; }
  catch (error) {
    initializing = null;
    status('Google Play Billing is not ready: ' + (error?.message || 'store unavailable') + '. Product setup in Play Console may still be pending.');
  }
}
window.endlessLoopBuyProduct = async productId => {
  if (!PRODUCT_IDS[productId]) return;
  if (!session()?.accessToken) {
    status('Please sign in to your player account before purchasing.');
    document.getElementById('accountOverlay')?.classList.add('show');
    return;
  }
  await initializeBilling();
  if (!initialized) return;
  const product = store.get(productId, Platform.GOOGLE_PLAY);
  const offer = product?.getOffer();
  if (!offer?.canPurchase) {
    status('This product is not currently available in Google Play. It may not have been created or activated in Play Console yet.');
    return;
  }
  status('Opening Google Play checkout…');
  try {
    const result = await offer.order();
    if (result?.isError) status(result.message || 'Google Play could not start checkout.');
  } catch (error) {
    status('Checkout could not start: ' + (error?.message || 'unknown error'));
  }
};
window.endlessLoopRestorePurchases = async () => {
  if (!session()?.accessToken) {
    status('Sign in first to restore purchases linked to your player account.');
    return;
  }
  try {
    await initializeBilling();
    if (initialized) await store.restorePurchases();
    const data = await refreshEntitlements();
    status(`Restored account entitlements · Premium: ${data.premium ? 'yes' : 'no'} · Hint credits: ${data.hintCredits}`);
  } catch (error) {
    status('Restore could not complete: ' + (error?.message || 'unknown error'));
  }
};
void initializeBilling();
