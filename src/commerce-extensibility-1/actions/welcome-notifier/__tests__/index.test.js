import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import auth from '@adobe/aio-lib-core-auth';
import libDb from '@adobe/aio-lib-db';
import { main } from '../index.js';
import { main as setup } from '../../setup-database/index.js';
import { ATTEMPTS_COLLECTION, OUTCOMES_COLLECTION } from '../delivery-store.js';
import { CUSTOMER_LINKS_COLLECTION } from '../customer-history.js';

const event = (value, id = 'event-1') => ({
  id, source: 'urn:commerce:test',
  WELCOME_CUSTOMER_KEY_SECRET: 'test-only-key-'.repeat(4),
  data: { value },
});
const created = { entity_id: '123', email: 'example@example.com', created_at: '2026-01-02 03:04:05', updated_at: '2026-01-02 03:04:05' };

function database(t) {
  const collections = new Map();
  for (const name of [ATTEMPTS_COLLECTION, OUTCOMES_COLLECTION, CUSTOMER_LINKS_COLLECTION]) {
    const records = new Map();
    const indexes = new Map();
    collections.set(name, {
      records,
      indexes,
      async insertOne(document) {
        if (records.has(document._id)) throw new Error('duplicate key');
        records.set(document._id, structuredClone(document));
        return { acknowledged: true };
      },
      async findOne({ _id }) { return records.get(_id) ?? null; },
      async createIndex(key, options) { indexes.set(options.name, { key, options }); },
    });
  }
  const client = {
    collection: (name) => collections.get(name),
    close: t.mock.fn(async () => {}),
  };
  t.mock.method(auth, 'generateAccessToken', async () => ({ access_token: 'test-token' }));
  const init = t.mock.method(libDb, 'init', async () => ({ connect: async () => client }));
  return {
    attempts: collections.get(ATTEMPTS_COLLECTION),
    outcomes: collections.get(OUTCOMES_COLLECTION),
    links: collections.get(CUSTOMER_LINKS_COLLECTION),
    client, init,
  };
}

function welcomeService(t) {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, options });
    return url === 'https://aisenseapi.com/services/v1/webhook_capture'
      ? { ok: true, json: async () => ({ capture_id: 'capture-123', update_url: 'https://aisenseapi.com/services/v1/webhook_capture/capture-123' }) }
      : { ok: true };
  });
  return requests;
}

test('new account sends the event timestamp and returns the capture id', async (t) => {
  const db = database(t);
  const requests = welcomeService(t);
  const before = Date.now();
  const result = await main(event(created));
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.capture_id, 'capture-123');
  assert.equal(result.body.status, 'delivered');
  assert.match(result.body.attempt_id, /^[a-f0-9]{64}$/);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, 'https://aisenseapi.com/services/v1/webhook_capture');
  assert.equal(requests[0].options.method, 'POST');
  assert.equal(requests[0].options.body, undefined);
  assert.equal(requests[1].url, 'https://aisenseapi.com/services/v1/webhook_capture/capture-123');
  assert.equal(requests[1].options.method, 'POST');
  assert.deepEqual(JSON.parse(requests[1].options.body), { email: created.email, created_at: created.created_at });
  const attempt = db.attempts.records.get(result.body.attempt_id);
  const outcome = db.outcomes.records.get(result.body.attempt_id);
  assert.deepEqual(Object.keys(attempt).sort(), ['_id', 'customer_key', 'event_at', 'status']);
  assert.deepEqual(Object.keys(outcome).sort(), ['_id', 'capture_id', 'completed_at', 'customer_key', 'event_at', 'status']);
  assert.equal(attempt.status, 'received');
  assert.equal(outcome.status, 'delivered');
  assert.match(attempt.customer_key, /^[a-f0-9]{64}$/);
  assert.equal(attempt.event_at.toISOString(), '2026-01-02T03:04:05.000Z');
  assert.ok(outcome.completed_at.getTime() >= before && outcome.completed_at.getTime() <= Date.now());
  const stored = JSON.stringify([attempt, outcome]);
  for (const forbidden of [created.email, 'event-1', 'urn:commerce:test', event(created).WELCOME_CUSTOMER_KEY_SECRET]) {
    assert.equal(stored.includes(forbidden), false);
  }
  assert.deepEqual(db.init.mock.calls[0].arguments[0], { token: 'test-token', region: 'amer' });
  assert.equal(db.client.close.mock.callCount(), 1);
  const link = db.links.records.get(result.body.attempt_id);
  assert.deepEqual(Object.keys(link).sort(), ['_id', 'customer_key', 'event_at']);
  assert.match(link.customer_key, /^[a-f0-9]{64}$/);
  assert.equal(link.event_at.toISOString(), attempt.event_at.toISOString());
  assert.equal(JSON.stringify(link).includes(created.email), false);
});

test('redelivery resolves the existing attempt without another send or history entry', async (t) => {
  const db = database(t);
  const requests = welcomeService(t);
  const first = await main(event(created));
  const original = structuredClone([...db.attempts.records.values(), ...db.outcomes.records.values()]);
  const second = await main(event(created));
  assert.deepEqual(second, {
    statusCode: 200,
    body: { ...first.body, duplicate: true },
  });
  assert.equal(requests.length, 2);
  assert.equal(db.attempts.records.size, 1);
  assert.equal(db.outcomes.records.size, 1);
  assert.deepEqual([...db.attempts.records.values(), ...db.outcomes.records.values()], original);
});

test('concurrent deliveries claim an event atomically', async (t) => {
  const db = database(t);
  const requests = welcomeService(t);
  const results = await Promise.all([main(event(created)), main(event(created))]);
  assert.equal(results.filter((result) => result.body.duplicate).length, 1);
  assert.equal(results[0].body.attempt_id, results[1].body.attempt_id);
  assert.equal(requests.length, 2);
  assert.equal(db.attempts.records.size, 1);
  assert.equal(db.outcomes.records.size, 1);
});

test('customer keys group normalized emails but remain scoped to their event source', async (t) => {
  const db = database(t);
  welcomeService(t);
  const first = await main(event(created, 'event-1'));
  const second = await main(event({ ...created, email: ' EXAMPLE@example.com ' }, 'event-2'));
  const third = await main({ ...event(created, 'event-1'), source: 'urn:commerce:other' });
  const key = (result) => db.attempts.records.get(result.body.attempt_id).customer_key;
  assert.equal(key(first), key(second));
  assert.notEqual(key(first), key(third));
  assert.notEqual(first.body.attempt_id, third.body.attempt_id);
});

test('later profile update is skipped without an outbound request', async (t) => {
  const db = database(t);
  const fetchMock = t.mock.method(globalThis, 'fetch', () => { throw new Error('must not send'); });
  assert.deepEqual(await main(event({ ...created, updated_at: '2026-01-03 03:04:05' })),
    { statusCode: 200, body: { skipped: true, reason: 'customer_updated' } });
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.equal(db.init.mock.callCount(), 0);
});

test('an explicit existing-customer flag skips even when timestamps match', async (t) => {
  const db = database(t);
  const requests = welcomeService(t);
  const result = await main(event({ ...created, _isNew: false }));
  assert.equal(result.body.reason, 'customer_updated');
  assert.equal(requests.length, 0);
  assert.equal(db.init.mock.callCount(), 0);
});

test('malformed events reject without database access or sending', async (t) => {
  const db = database(t);
  const fetchMock = t.mock.method(globalThis, 'fetch', () => { throw new Error('must not send'); });
  for (const payload of [undefined, { ...created, email: undefined }, { ...created, created_at: 123 }, { ...created, updated_at: null }]) {
    assert.deepEqual(await main(event(payload)), { statusCode: 400, body: { error: 'invalid_payload' } });
  }
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.equal(db.init.mock.callCount(), 0);
});

test('missing event identity or an invalid timestamp cannot create an attempt', async (t) => {
  const db = database(t);
  const requests = welcomeService(t);
  for (const payload of [
    { ...event(created), id: undefined },
    { ...event(created), source: '' },
    event({ ...created, created_at: 'invalid', updated_at: 'invalid' }),
  ]) {
    const result = await main(payload);
    assert.equal(result.statusCode, 400);
    assert.equal(result.body.error, 'invalid_event_identity_or_timestamp');
  }
  assert.equal(db.init.mock.callCount(), 0);
  assert.equal(requests.length, 0);
});

test('a missing customer-key secret fails before accessing storage or sending', async (t) => {
  const db = database(t);
  const requests = welcomeService(t);
  const result = await main({ ...event(created), WELCOME_CUSTOMER_KEY_SECRET: undefined });
  assert.equal(result.statusCode, 500);
  assert.equal(db.init.mock.callCount(), 0);
  assert.equal(requests.length, 0);
  const short = await main({ ...event(created), WELCOME_CUSTOMER_KEY_SECRET: 'short' });
  assert.equal(short.statusCode, 500);
  assert.equal(short.body.error, 'customer_key_secret_not_configured');
  assert.equal(db.init.mock.callCount(), 0);
  assert.equal(requests.length, 0);
});

test('remote failure stores a bounded category and is not resent on redelivery', async (t) => {
  const db = database(t);
  const logs = t.mock.method(console, 'error', () => {});
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => ({
    ok: false, status: 400, text: async () => `upstream response contains ${created.email}`,
  }));
  const first = await main(event(created));
  assert.equal(first.statusCode, 502);
  assert.equal(first.body.error, 'welcome_notification_failed');
  const outcome = db.outcomes.records.get(first.body.attempt_id);
  assert.equal(outcome.status, 'failed');
  assert.equal(outcome.error_category, 'upstream_rejected');
  assert.equal('capture_id' in outcome, false);
  const second = await main(event(created));
  assert.equal(second.body.status, 'failed');
  assert.equal(second.body.duplicate, true);
  assert.equal(fetchMock.mock.callCount(), 1);
  assert.equal(db.attempts.records.size, 1);
  assert.equal(db.outcomes.records.size, 1);
  assert.equal(JSON.stringify([outcome, logs.mock.calls]).includes(created.email), false);
});

test('storage failure fails closed without notifying or swallowing a non-duplicate insert error', async (t) => {
  const db = database(t);
  const requests = welcomeService(t);
  t.mock.method(db.attempts, 'insertOne', async () => { throw new Error('storage offline'); });
  const result = await main(event(created));
  assert.equal(result.statusCode, 503);
  assert.equal(result.body.error, 'delivery_history_unavailable');
  assert.equal(requests.length, 0);
  assert.equal(db.outcomes.records.size, 0);
  assert.equal(db.client.close.mock.callCount(), 1);
});

test('an ambiguous claim write is treated as received and never sent', async (t) => {
  const db = database(t);
  const requests = welcomeService(t);
  t.mock.method(db.attempts, 'insertOne', async (document) => {
    db.attempts.records.set(document._id, structuredClone(document));
    throw new Error('connection lost after insert');
  });
  const result = await main(event(created));
  assert.equal(result.body.status, 'received');
  assert.equal(result.body.duplicate, true);
  assert.equal(requests.length, 0);
});

test('a failed outcome write after sending remains received and is never resent', async (t) => {
  const db = database(t);
  const requests = welcomeService(t);
  t.mock.method(db.outcomes, 'insertOne', async () => { throw new Error('storage offline'); });
  const first = await main(event(created));
  assert.equal(first.statusCode, 503);
  const second = await main(event(created));
  assert.equal(second.body.duplicate, true);
  assert.equal(second.body.status, 'received');
  assert.equal(requests.length, 2);
  assert.equal(db.attempts.records.size, 1);
  assert.equal(db.outcomes.records.size, 0);
});

test('database authentication failure is explicit and never contacts the welcome service', async (t) => {
  const db = database(t);
  const requests = welcomeService(t);
  t.mock.method(auth, 'generateAccessToken', async () => { throw new Error('authentication failed'); });
  const result = await main(event(created));
  assert.equal(result.statusCode, 503);
  assert.equal(db.init.mock.callCount(), 0);
  assert.equal(requests.length, 0);
});

test('setup creates attempt/outcome indexes and the customer link pagination index idempotently', async (t) => {
  const db = database(t);
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await setup({}), { statusCode: 200, body: { configured: true, region: 'amer' } });
  }
  for (const collection of [db.attempts, db.outcomes]) {
    assert.equal(collection.records.size, 0);
    assert.deepEqual(collection.indexes.get('customer_event_desc'), {
      key: { customer_key: 1, event_at: -1 }, options: { name: 'customer_event_desc' },
    });
  }
  assert.equal(db.links.records.size, 0);
  assert.deepEqual(db.links.indexes.get('customer_event_attempt_desc'), {
    key: { customer_key: 1, event_at: -1, _id: -1 }, options: { name: 'customer_event_attempt_desc' },
  });
  assert.equal(db.client.close.mock.callCount(), 2);
});

test('invalid supplied entity IDs fail before storage or notification, while updates still skip', async (t) => {
  const db = database(t);
  const requests = welcomeService(t);
  for (const entity_id of [null, { $ne: null }, ['123'], '0', '01']) {
    assert.equal((await main(event({ ...created, entity_id }))).statusCode, 400);
  }
  assert.equal(db.init.mock.callCount(), 0);
  assert.equal(requests.length, 0);
  const skipped = await main(event({ ...created, entity_id: undefined, updated_at: '2026-01-03 03:04:05' }));
  assert.equal(skipped.body.skipped, true);
});

test('legacy events remain deliverable while a manual upgrade is pending, without guessing customer links', async (t) => {
  const db = database(t);
  const requests = welcomeService(t);
  const warnings = t.mock.method(console, 'warn', () => {});
  const legacyEvent = event({ ...created, entity_id: undefined });
  const first = await main(legacyEvent);
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.capture_id, 'capture-123');
  assert.equal(db.attempts.records.size, 1);
  assert.equal(db.outcomes.records.size, 1);
  assert.equal(db.links.records.size, 0);
  assert.equal(requests.length, 2);
  const duplicate = await main(legacyEvent);
  assert.equal(duplicate.body.duplicate, true);
  assert.equal(requests.length, 2);
  assert.equal(warnings.mock.calls[0].arguments[0], 'welcome_notifier_customer_link_missing');
  assert.equal(JSON.stringify(warnings.mock.calls).includes(created.email), false);
  const linked = await main(event(created));
  assert.equal(linked.body.duplicate, true);
  assert.equal(db.links.records.size, 1);
  assert.equal(requests.length, 2);
});

test('setup fails explicitly on index creation failure and closes its database connection', async (t) => {
  const db = database(t);
  t.mock.method(db.attempts, 'createIndex', async () => { throw new Error('index conflict'); });
  await assert.rejects(setup({}), { message: 'Welcome delivery database setup failed' });
  assert.equal(db.client.close.mock.callCount(), 1);
});

test('deploy hook invokes the private setup action and accepts only a confirmed setup result', () => {
  const source = readFileSync(new URL('../../../../../scripts/setup-database.cjs', import.meta.url), 'utf8');
  for (const output of [
    { statusCode: 200, body: { configured: true, region: 'amer' } },
    { statusCode: 500, body: { configured: false } },
    { error: 'action activation failed' },
    'invalid JSON',
    new Error('CLI authentication failed'),
  ]) {
    const process = { exitCode: 0 };
    const errors = [];
    let invocation;
    runInNewContext(source, {
      require(name) {
        assert.equal(name, 'node:child_process');
        return {
          execFileSync(command, args) {
            invocation = { command, args: Array.from(args) };
            if (output instanceof Error) throw output;
            return typeof output === 'string' ? output : JSON.stringify(output);
          },
        };
      },
      process,
      console: { log() {}, error: (message) => errors.push(message) },
    });
    assert.deepEqual(invocation, {
      command: 'aio',
      args: ['runtime', 'action', 'invoke', 'welcome-storage/setup', '--blocking', '--result'],
    });
    const succeeded = output.statusCode === 200;
    assert.equal(process.exitCode, succeeded ? 0 : 1);
    assert.equal(errors.length, succeeded ? 0 : 1);
  }
});
