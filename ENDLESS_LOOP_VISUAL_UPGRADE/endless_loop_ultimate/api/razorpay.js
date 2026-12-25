import crypto from 'node:crypto';

function credentials() {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret) throw new Error('Razorpay is not configured on the server.');
  return { keyId, keySecret };
}
export async function createRazorpayOrder({ amount, receipt, notes = {} }) {
  const { keyId, keySecret } = credentials();
  const response = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(keyId + ':' + keySecret).toString('base64'),
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ amount, currency: 'INR', receipt, notes })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.id) throw new Error(data.error?.description || 'Razorpay order creation failed.');
  return { id: data.id, amount: data.amount, currency: data.currency, keyId };
}
export function verifyRazorpaySignature({ orderId, paymentId, signature }) {
  const { keySecret } = credentials();
  const expected = crypto.createHmac('sha256', keySecret).update(orderId + '|' + paymentId).digest();
  let received;
  try { received = Buffer.from(String(signature || ''), 'hex'); } catch { return false; }
  return received.length === expected.length && crypto.timingSafeEqual(received, expected);
}
export async function fetchRazorpayPayment(paymentId) {
  const { keyId, keySecret } = credentials();
  const response = await fetch('https://api.razorpay.com/v1/payments/' + encodeURIComponent(paymentId), {
    headers: { Authorization: 'Basic ' + Buffer.from(keyId + ':' + keySecret).toString('base64') }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error?.description || 'Could not confirm payment with Razorpay.');
  return data;
}
