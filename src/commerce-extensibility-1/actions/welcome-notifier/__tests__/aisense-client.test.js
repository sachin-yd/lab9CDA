import test from 'node:test';
import assert from 'node:assert/strict';
import { notifyWelcome } from '../aisense-client.js';

const session = { ok: true, json: async () => ({ capture_id: 'id-1', update_url: 'https://aisenseapi.com/services/v1/webhook_capture/id-1' }) };

test('retries a transient session error then sends exactly one notification', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    requests.push(url);
    return requests.length === 1 ? { ok: false, status: 503 } : requests.length === 2 ? session : { ok: true };
  });
  assert.equal(await notifyWelcome('example@example.com', '2026-01-02 03:04:05'), 'id-1');
  assert.equal(requests.length, 3);
});

test('retries a transient notification error at most three times', async (t) => {
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async () => ++attempts === 1 ? session : { ok: false, status: 503 });
  await assert.rejects(notifyWelcome('example@example.com', '2026-01-02 03:04:05'), (error) => error.status === 503);
  assert.equal(attempts, 4);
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
