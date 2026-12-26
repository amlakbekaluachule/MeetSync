import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseOrigins, rateLimit } from './http';

test('parseOrigins splits, trims, dedupes and falls back', () => {
  assert.deepEqual(parseOrigins('https://a.example, https://b.example', 'https://a.example'), [
    'https://a.example',
    'https://b.example',
  ]);
  assert.deepEqual(parseOrigins(undefined, ''), ['http://localhost:3000']);
});

test('rateLimit allows up to max then returns 429 with Retry-After', () => {
  const limiter = rateLimit({ windowMs: 60_000, max: 2 });
  const run = () => {
    let status = 200;
    let nexted = false;
    const headers: Record<string, string> = {};
    const req: any = { path: '/api/meetings', baseUrl: '', ip: '203.0.113.9', socket: {} };
    const res: any = {
      setHeader: (k: string, v: string) => (headers[k] = v),
      status: (code: number) => ((status = code), res),
      json: () => res,
    };
    limiter(req, res, () => (nexted = true));
    return { status, nexted, headers };
  };
  assert.equal(run().nexted, true);
  assert.equal(run().nexted, true);
  const blocked = run();
  assert.equal(blocked.nexted, false);
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers['Retry-After']) > 0);
});
