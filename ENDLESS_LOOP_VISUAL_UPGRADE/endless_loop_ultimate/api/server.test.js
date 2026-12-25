import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeEmail, hashRefreshToken, validPassword } from './server.js';
import { checkoutSignature, webhookSignature, safeEqualHex } from './razorpay.js';

test('email normalization is deterministic', () => {
  assert.equal(normalizeEmail('  Player@Example.COM '), 'player@example.com');
});
test('refresh tokens are stored as one-way SHA-256 hashes', () => {
  const a = hashRefreshToken('a-long-random-refresh-token-value');
  assert.equal(a, hashRefreshToken('a-long-random-refresh-token-value'));
  assert.notEqual(a, 'a-long-random-refresh-token-value');
  assert.equal(a.length, 64);
});
test('password policy accepts long passwords and rejects weak inputs', () => {
  assert.equal(validPassword('correct horse battery staple'), true);
  assert.equal(validPassword('short'), false);
  assert.equal(validPassword('x'.repeat(129)), false);
  assert.equal(validPassword(null), false);
});
test('Razorpay checkout HMAC matches the expected order|payment payload', () => {
  const signature = checkoutSignature('order_test123', 'pay_test456', 'test_secret');
  assert.equal(signature.length, 64);
  assert.equal(safeEqualHex(signature, checkoutSignature('order_test123', 'pay_test456', 'test_secret')), true);
  assert.equal(safeEqualHex(signature, checkoutSignature('order_other', 'pay_test456', 'test_secret')), false);
});
test('Razorpay webhook HMAC covers the exact raw request bytes', () => {
  const body = Buffer.from('{"event":"payment.captured"}');
  const signature = webhookSignature(body, 'webhook_secret');
  assert.equal(safeEqualHex(signature, webhookSignature(body, 'webhook_secret')), true);
  assert.equal(safeEqualHex(signature, webhookSignature(Buffer.from('{"event":"payment.failed"}'), 'webhook_secret')), false);
});
test('Razorpay signature comparison rejects malformed or non-hex values', () => {
  assert.equal(safeEqualHex('bad', 'bad'), false);
  assert.equal(safeEqualHex('g'.repeat(64), 'g'.repeat(64)), false);
  assert.equal(safeEqualHex(null, 'a'.repeat(64)), false);
});
