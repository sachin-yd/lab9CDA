import test from 'node:test';
import assert from 'node:assert/strict';
import { notifyWelcome } from '../aisense-client.js';

const session = { ok: true, json: async () => ({ capture_id: 'id-1', update_url: 'https://aisenseapi.com/services/v1/webhook_capture/id-1' }) };

test('invalid capture IDs are rejected before notification and cannot enter history', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => ({
    ok: true, json: async () => ({ capture_id: 'synthetic@example.invalid',
      update_url: 'https://aisenseapi.com/services/v1/webhook_capture/id-1' }),
  }));
  await assert.rejects(notifyWelcome('synthetic@example.invalid', '2026-01-02 03:04:05'),
    error => error.category === 'invalid_capture_response');
  assert.equal(fetchMock.mock.callCount(), 1);
});

test('does not retry a transient session error', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    requests.push(url);
    return requests.length === 1 ? { ok: false, status: 503 } : requests.length === 2 ? session : { ok: true };
  });
  await assert.rejects(notifyWelcome('example@example.com', '2026-01-02 03:04:05'),
    (error) => error.category === 'upstream_unavailable' && error.status === 503);
  assert.equal(requests.length, 1);
});

test('does not retry a transient notification error', async (t) => {
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async () => ++attempts === 1 ? session : { ok: false, status: 503 });
  await assert.rejects(notifyWelcome('example@example.com', '2026-01-02 03:04:05'), (error) => error.status === 503);
  assert.equal(attempts, 2);
});

test('does not retry 4xx errors from the update URL', async (t) => {
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async () => ++attempts === 1 ? session : { ok: false, status: 422 });
  await assert.rejects(notifyWelcome('example@example.com', '2026-01-02 03:04:05'), (error) => error.status === 422);
  assert.equal(attempts, 2);
});

test('rejects a returned URL outside the capture service', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => ({
    ok: true, json: async () => ({ capture_id: 'id-1', update_url: 'https://evil.example/steal' }),
  }));
  await assert.rejects(notifyWelcome('example@example.com', '2026-01-02 03:04:05'));
  assert.equal(fetchMock.mock.callCount(), 1);
});

test('a network failure after a notification may have been accepted never causes a retry', async (t) => {
  let requests = 0;
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => {
    if (++requests === 1) return session;
    throw new TypeError('connection reset after send');
  });
  await assert.rejects(notifyWelcome('example@example.com', '2026-01-02 03:04:05'),
    (error) => error.category === 'network');
  assert.equal(fetchMock.mock.callCount(), 2);
});

test('capture response parsing errors expose only a bounded category', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: true, json: async () => { throw new SyntaxError('sensitive upstream response'); },
  }));
  await assert.rejects(notifyWelcome('example@example.com', '2026-01-02 03:04:05'),
    (error) => error.category === 'invalid_capture_response' && !error.message.includes('sensitive'));
});
