import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { verifyRazorpaySignature } from './razorpay.js';

test('Razorpay checkout signature accepts the exact order/payment pair', () => {
  process.env.RAZORPAY_KEY_ID = 'rzp_test_example';
  process.env.RAZORPAY_KEY_SECRET = 'test_secret_for_unit_tests';
  const orderId = 'order_1234567890';
  const paymentId = 'pay_1234567890';
  const signature = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
    .update(orderId + '|' + paymentId).digest('hex');
  assert.equal(verifyRazorpaySignature({ orderId, paymentId, signature }), true);
  assert.equal(verifyRazorpaySignature({ orderId, paymentId: 'pay_other', signature }), false);
});
