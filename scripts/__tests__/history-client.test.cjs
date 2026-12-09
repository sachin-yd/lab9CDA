const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const YAML = require('yaml');
const { requestHistory, parseHistoryPage, selectedCustomerId, closeHistory } =
  require('../../src/commerce-backend-ui-2/web-src/src/history-client.ts');
const endpoint = 'https://synthetic-stage.adobeio-static.net/api/v1/web/welcome-history/delivery-history';
const page = { items: [], next_cursor: null, history_coverage: 'linked_attempts_only' };
const options = () => ({ endpoint, customerId: '123', imsToken: 'synthetic-token',
  imsOrgId: 'synthetic@AdobeOrg', signal: new AbortController().signal });

test('Admin requests validate a single ID and send only scalar inputs with IMS token and org headers', async t => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => page }));
  assert.deepEqual(await requestHistory(options()), { items: [], next_cursor: null });
  const request = fetchMock.mock.calls[0].arguments[1];
  assert.deepEqual(JSON.parse(request.body), { customer_id: '123', limit: 20 });
  assert.equal(request.headers.Authorization, 'Bearer synthetic-token');
  assert.equal(request.headers['x-gw-ims-org-id'], 'synthetic@AdobeOrg');
  assert.equal(request.redirect, 'error');
  for (const selection of [[], ['123', '456'], ['01'], [{ $ne: null }], [1], ['0']]) {
    assert.throws(() => selectedCustomerId(selection));
  }
  await assert.rejects(requestHistory({ ...options(), customerId: { $ne: null } }));
  await assert.rejects(requestHistory({ ...options(), endpoint: 'https://other.example/steal' }));
  assert.equal(fetchMock.mock.callCount(), 1);
});

test('Admin distinguishes empty history, denied access, and server errors without exposing upstream responses', async t => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => ({ ok: false, status: 503,
    json: async () => ({ email: 'synthetic@example.invalid', token: 'synthetic-token' }) }));
  await assert.rejects(requestHistory(options()), { message: 'Unable to load delivery history. Try again.' });
  fetchMock.mock.restore();
  t.mock.method(globalThis, 'fetch', async () => ({ ok: false, status: 403 }));
  await assert.rejects(requestHistory(options()), /permission/);
  assert.deepEqual(parseHistoryPage(page), { items: [], next_cursor: null });
  assert.throws(() => parseHistoryPage({ error: 'storage_unavailable' }));
});

test('Admin response allowlist excludes customer payloads and rejects unsafe capture IDs and error categories', () => {
  const delivered = {
    attempt_id: 'a'.repeat(64), status: 'delivered', event_at: '2026-01-01T00:00:00.000Z',
    completed_at: '2026-01-01T00:00:01.000Z', capture_id: 'capture-123',
  };
  const parsed = parseHistoryPage({ ...page, items: [{ ...delivered, email: 'synthetic@example.invalid', raw_event: {} }] });
  assert.deepEqual(parsed.items[0], delivered);
  assert.equal(JSON.stringify(parsed).includes('synthetic@example.invalid'), false);
  assert.throws(() => parseHistoryPage({ ...page, items: [{ ...delivered, capture_id: 'synthetic@example.invalid' }] }));
  assert.throws(() => parseHistoryPage({ ...page, items: [{ ...delivered, status: 'failed', error_category: 'raw response' }] }));
  assert.throws(() => parseHistoryPage({ ...page, items: Array(21).fill(delivered) }));
});

test('Admin closes through the host and reports missing/failing host connections', async () => {
  let closed = 0;
  await closeHistory({ close: async () => { closed++; } });
  assert.equal(closed, 1);
  await assert.rejects(closeHistory(null), /unavailable/);
  await assert.rejects(closeHistory({ close: async () => { throw new Error('synthetic-token'); } }),
    { message: 'Unable to close the view. Try again.' });
});

test('history action is protected and the generated Admin view has single-selection ACL protection', () => {
  const root = path.resolve(__dirname, '../..');
  const ext = YAML.parse(fs.readFileSync(path.join(root, 'src/commerce-backend-ui-2/ext.config.yaml'), 'utf8'));
  const action = ext.runtimeManifest.packages['welcome-history'].actions['delivery-history'];
  assert.equal(action.annotations['require-adobe-auth'], true);
  assert.equal(action.annotations['include-ims-credentials'], true);
  assert.equal(action.annotations.final, true);
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'src/commerce-extensibility-1/.generated/app.commerce.manifest.json')));
  const view = manifest.adminUi.customer.massActions[0];
  assert.equal(view.aclProtected, true);
  assert.equal(view.selectionLimit, 1);
  const viewUrl = new URL(`https://synthetic-stage.adobeio-static.net/index.html${view.path}`);
  assert.equal(viewUrl.pathname, '/index.html');
  assert.equal(viewUrl.hash, '#/delivery-history');
  assert.ok(manifest.eventing.commerce[0].events[0].fields.some(field => field.name === 'entity_id'));
});
