import test from 'node:test';
import assert from 'node:assert/strict';
import { main } from '../index.js';

const event = (value) => ({ data: { value } });
const created = { email: 'example@example.com', created_at: '2026-01-02 03:04:05', updated_at: '2026-01-02 03:04:05' };

test('new account sends the event timestamp and returns the capture id', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, options });
    return requests.length === 1
      ? { ok: true, json: async () => ({ capture_id: 'capture-123', update_url: 'https://aisenseapi.com/services/v1/webhook_capture/capture-123' }) }
      : { ok: true };
  });
  assert.deepEqual(await main(event(created)), { statusCode: 200, body: { capture_id: 'capture-123' } });
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, 'https://aisenseapi.com/services/v1/webhook_capture');
  assert.equal(requests[0].options.method, 'POST');
  assert.equal(requests[0].options.body, undefined);
  assert.equal(requests[1].url, 'https://aisenseapi.com/services/v1/webhook_capture/capture-123');
  assert.equal(requests[1].options.method, 'POST');
  assert.deepEqual(JSON.parse(requests[1].options.body), { email: created.email, created_at: created.created_at });
});

test('later profile update is skipped without an outbound request', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', () => { throw new Error('must not send'); });
  assert.deepEqual(await main(event({ ...created, updated_at: '2026-01-03 03:04:05' })),
    { statusCode: 200, body: { skipped: true, reason: 'customer_updated' } });
  assert.equal(fetchMock.mock.callCount(), 0);
});

test('malformed events skip without throwing or sending', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', () => { throw new Error('must not send'); });
  for (const payload of [undefined, { ...created, email: undefined }, { ...created, created_at: 123 }, { ...created, updated_at: null }]) {
    assert.deepEqual(await main(event(payload)), { statusCode: 200, body: { skipped: true, reason: 'invalid_payload' } });
  }
  assert.equal(fetchMock.mock.callCount(), 0);
});

test('terminal remote failure returns a safe 502', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => ({ ok: false, status: 400 }));
  assert.deepEqual(await main(event(created)), { statusCode: 502, body: { error: 'welcome_notification_failed' } });
  assert.equal(fetchMock.mock.callCount(), 1);
});
