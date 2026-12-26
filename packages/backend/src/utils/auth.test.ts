import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateToken, verifyToken, hashPassword, comparePassword } from './auth';

test('JWT round-trips user identity', () => {
  process.env.JWT_SECRET = 'test-secret';
  const token = generateToken({ id: 'user-1', email: 'a@example.com' } as never);
  const payload = verifyToken(token);
  assert.equal(payload.userId, 'user-1');
  assert.equal(payload.email, 'a@example.com');
});

test('password hashing verifies only the correct password', async () => {
  const hash = await hashPassword('correct horse battery staple');
  assert.equal(await comparePassword('correct horse battery staple', hash), true);
  assert.equal(await comparePassword('wrong password', hash), false);
});
