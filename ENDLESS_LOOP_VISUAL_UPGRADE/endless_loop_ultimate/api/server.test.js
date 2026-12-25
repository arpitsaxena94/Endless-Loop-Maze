import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeEmail, hashRefreshToken, validPassword } from './server.js';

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