import test from 'node:test';
import assert from 'node:assert/strict';
import auth from '@adobe/aio-lib-core-auth';
import libDb from '@adobe/aio-lib-db';
import { main } from '../index.js';
import { main as link } from '../../link-history/index.js';
import { main as notify } from '../../welcome-notifier/index.js';
import { entityCustomerKey, CUSTOMER_LINKS_COLLECTION, linkCustomerAttempt } from '../../welcome-notifier/customer-history.js';
import { ATTEMPTS_COLLECTION, OUTCOMES_COLLECTION, customerKey, attemptId } from '../../welcome-notifier/delivery-store.js';

const secret = 'synthetic-history-key-'.repeat(3);
const params = (extra = {}) => ({
  __ims_oauth_s2s: { client_id: 'synthetic-client', client_secret: 'synthetic-secret', org_id: 'synthetic@AdobeOrg' },
  __ow_method: 'post',
  __ow_headers: { authorization: 'Bearer synthetic-token', 'x-gw-ims-org-id': 'synthetic@AdobeOrg' },
  WELCOME_CUSTOMER_KEY_SECRET: secret, customer_id: '123', ...extra,
});
const id = (number) => number.toString(16).padStart(64, '0');
const eventAt = new Date('2026-01-01T00:00:00.000Z');

function db(t) {
  const tables = new Map();
  const queries = [];
  for (const name of [CUSTOMER_LINKS_COLLECTION, ATTEMPTS_COLLECTION, OUTCOMES_COLLECTION]) {
    const records = [];
    tables.set(name, {
      records,
      async insertOne(record) {
        if (records.some(item => item._id === record._id)) throw new Error('duplicate');
        records.push(structuredClone(record));
      },
      async findOne(filter) {
        queries.push({ name, filter });
        return records.find(item => item._id === filter._id);
      },
      find(filter, options) {
        queries.push({ name, filter, options });
        return { async toArray() {
          let results = records.filter(record => {
            if (filter.customer_key && record.customer_key !== filter.customer_key) return false;
            if (filter._id?.$in && !filter._id.$in.includes(record._id)) return false;
            if (filter.$or) {
              const [older, same] = filter.$or;
              return record.event_at < older.event_at.$lt ||
                (+record.event_at === +same.event_at && record._id < same._id.$lt);
            }
            return true;
          });
          if (options.sort) results = results.toSorted((a, b) => +b.event_at - +a.event_at || b._id.localeCompare(a._id));
          return results.slice(0, options.limit).map(record => structuredClone(record));
        } };
      },
    });
  }
  const client = { collection: name => tables.get(name), close: t.mock.fn(async () => {}) };
  t.mock.method(auth, 'generateAccessToken', async () => ({ access_token: 'synthetic-db-token' }));
  const init = t.mock.method(libDb, 'init', async () => ({ connect: async () => client }));
  const seed = (number, status = 'received', customer = '123', time = eventAt) => {
    const key = entityCustomerKey(customer, secret);
    const attempt = { _id: id(number), customer_key: 'legacy-hashed-key', event_at: time, status: 'received' };
    tables.get(ATTEMPTS_COLLECTION).records.push(attempt);
    tables.get(CUSTOMER_LINKS_COLLECTION).records.push({ _id: attempt._id, customer_key: key, event_at: time });
    if (status !== 'received') tables.get(OUTCOMES_COLLECTION).records.push({
      ...attempt, status, completed_at: new Date(+time + 1000),
      ...(status === 'delivered' ? { capture_id: 'capture-123' } : { error_category: 'timeout' }),
    });
  };
  return { tables, client, init, queries, seed };
}

test('history requires token/org, matching workspace org, and rejects object filters before opening DB', async (t) => {
  const store = db(t);
  const responses = [
    [params({ __ow_headers: {} }), 401],
    [params({ __ow_headers: { authorization: 'Bearer synthetic-token', 'x-gw-ims-org-id': 'other@AdobeOrg' } }), 403],
    [params({ __ow_method: 'get' }), 405],
    [params({ WELCOME_CUSTOMER_KEY_SECRET: '' }), 500],
    ...[undefined, '0', '01', '-1', '1.2', '123abc', ['123'], { $ne: null }, Number.MAX_SAFE_INTEGER + 1].map(customer_id => [params({ customer_id }), 400]),
    [params({ filter: { $where: 'unsafe' } }), 400],
    [params({ customer_key: { $ne: null } }), 400],
    ...[0, -1, 51, 1.5, '01', [], { $gt: 0 }].map(limit => [params({ limit }), 400]),
  ];
  for (const [request, status] of responses) assert.equal((await main(request)).statusCode, status);
  assert.equal(store.init.mock.callCount(), 0);
});

test('history returns newest linked attempts, merges immutable outcomes, and excludes sensitive fields', async (t) => {
  const store = db(t);
  store.seed(1);
  store.seed(2, 'failed');
  store.seed(3, 'delivered', '123', new Date(+eventAt + 5000));
  store.seed(4, 'delivered', '999');
  store.tables.get(ATTEMPTS_COLLECTION).records[0].email = 'synthetic@example.invalid';
  store.tables.get(OUTCOMES_COLLECTION).records[0].raw_response = 'synthetic sensitive response';
  const result = await main(params({ limit: 50 }));
  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.body.items.map(item => [item.attempt_id, item.status]), [
    [id(3), 'delivered'], [id(2), 'failed'], [id(1), 'received'],
  ]);
  assert.equal(result.body.items[0].capture_id, 'capture-123');
  assert.equal(result.body.items[1].error_category, 'timeout');
  assert.equal(result.body.next_cursor, null);
  for (const value of ['synthetic@example.invalid', 'synthetic sensitive response', 'legacy-hashed-key', 'customer_key', 'synthetic-token', secret]) {
    assert.equal(JSON.stringify(result.body).includes(value), false);
  }
  assert.deepEqual(store.queries[0].filter, { customer_key: entityCustomerKey('123', secret) });
  assert.deepEqual(store.queries[0].options.sort, { event_at: -1, _id: -1 });
  assert.equal(store.queries[0].options.limit, 51);
  assert.equal(store.client.close.mock.callCount(), 1);
});

test('signed pagination handles equal timestamps and rejects tampered or cross-customer cursors before DB access', async (t) => {
  const store = db(t);
  for (let number = 1; number <= 5; number++) store.seed(number);
  const first = await main(params({ limit: 2 }));
  assert.deepEqual(first.body.items.map(item => item.attempt_id), [id(5), id(4)]);
  const second = await main(params({ limit: 2, cursor: first.body.next_cursor }));
  assert.deepEqual(second.body.items.map(item => item.attempt_id), [id(3), id(2)]);
  const third = await main(params({ limit: 2, cursor: second.body.next_cursor }));
  assert.deepEqual(third.body.items.map(item => item.attempt_id), [id(1)]);
  assert.equal(third.body.next_cursor, null);
  const opened = store.init.mock.callCount();
  for (const request of [
    params({ cursor: first.body.next_cursor, customer_id: '999' }),
    params({ cursor: `${first.body.next_cursor.slice(0, -1)}!` }),
    params({ cursor: { $ne: null } }), params({ cursor: '' }), params({ cursor: 'a'.repeat(513) }),
  ]) assert.equal((await main(request)).statusCode, 400);
  assert.equal(store.init.mock.callCount(), opened);
});

test('no history is a successful empty page, whereas forced reads, auth, and cleanup failures are explicit errors', async (t) => {
  const store = db(t);
  const empty = await main(params());
  assert.deepEqual(empty.body, { items: [], next_cursor: null, history_coverage: 'linked_attempts_only' });
  assert.equal(store.queries.length, 1);
  const logs = t.mock.method(console, 'error', () => {});
  const links = store.tables.get(CUSTOMER_LINKS_COLLECTION);
  t.mock.method(links, 'find', () => ({ toArray: async () => { throw new Error('synthetic-token customer payload'); } }));
  const failed = await main(params());
  assert.deepEqual(failed, { statusCode: 503, body: { error: 'delivery_history_unavailable' } });
  assert.equal('items' in failed.body, false);
  assert.equal(JSON.stringify(logs.mock.calls).includes('synthetic-token'), false);
  links.find.mock.restore();
  t.mock.method(store.client, 'close', async () => { throw new Error('close failed'); });
  assert.equal((await main(params())).statusCode, 503);
});

test('history fails closed on missing/corrupt attempts or outcome read failures rather than returning an empty page', async (t) => {
  const store = db(t);
  store.seed(1, 'delivered');
  const outcomes = store.tables.get(OUTCOMES_COLLECTION);
  t.mock.method(outcomes, 'find', () => ({ toArray: async () => { throw new Error('read failed'); } }));
  assert.equal((await main(params())).statusCode, 503);
  outcomes.find.mock.restore();
  outcomes.records[0].capture_id = 'synthetic@example.invalid';
  assert.equal((await main(params())).statusCode, 503);
  store.tables.get(ATTEMPTS_COLLECTION).records.length = 0;
  assert.equal((await main(params())).statusCode, 503);
});

test('legacy backfill is append-only and idempotent; conflicting mappings and missing attempts fail without sending', async (t) => {
  const store = db(t);
  const fetchMock = t.mock.method(globalThis, 'fetch', () => { throw new Error('must not send'); });
  const attempt = { _id: id(1), customer_key: 'legacy-email-hash', event_at: eventAt, status: 'received' };
  store.tables.get(ATTEMPTS_COLLECTION).records.push(attempt);
  const original = structuredClone(attempt);
  for (let pass = 0; pass < 2; pass++) {
    const result = await link(params({ attempt_id: id(1) }));
    assert.equal(result.statusCode, 200);
  }
  assert.deepEqual(attempt, original);
  assert.equal(store.tables.get(CUSTOMER_LINKS_COLLECTION).records.length, 1);
  assert.equal((await link(params({ attempt_id: id(1), customer_id: '999' }))).statusCode, 503);
  assert.equal((await link(params({ attempt_id: id(2) }))).statusCode, 404);
  assert.equal((await link(params({ attempt_id: { $ne: null } }))).statusCode, 400);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test('customer link failure prevents sending and repeated claims never send, while legacy redelivery creates a link only', async (t) => {
  const store = db(t);
  const links = store.tables.get(CUSTOMER_LINKS_COLLECTION);
  const fetchMock = t.mock.method(globalThis, 'fetch', () => { throw new Error('must not send'); });
  const event = {
    ...params(), id: 'synthetic-event', source: 'urn:synthetic',
    data: { value: { entity_id: '123', email: 'synthetic@example.invalid',
      created_at: '2026-01-01 00:00:00', updated_at: '2026-01-01 00:00:00' } },
  };
  t.mock.method(links, 'insertOne', async () => { throw new Error('link write failed'); });
  assert.equal((await notify(event)).statusCode, 503);
  links.insertOne.mock.restore();
  const redelivered = await notify(event);
  assert.equal(redelivered.body.duplicate, true);
  assert.equal(redelivered.body.status, 'received');
  assert.equal((await main(params())).body.items.length, 1);
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.equal(store.tables.get(ATTEMPTS_COLLECTION).records[0]._id, attemptId(event.source, event.id));
  assert.equal(store.tables.get(ATTEMPTS_COLLECTION).records[0].customer_key,
    customerKey(event.source, event.data.value.email, secret));
});

test('ambiguous link acknowledgement resolves the same immutable mapping', async (t) => {
  const store = db(t);
  const links = store.tables.get(CUSTOMER_LINKS_COLLECTION);
  t.mock.method(links, 'insertOne', async record => {
    links.records.push(record);
    throw new Error('acknowledgement lost');
  });
  await linkCustomerAttempt(store.client, { _id: id(1), event_at: eventAt }, entityCustomerKey('123', secret));
  assert.equal(links.records.length, 1);
});
