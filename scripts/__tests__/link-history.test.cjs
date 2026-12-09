const test = require('node:test');
const assert = require('node:assert/strict');
const { validateMappings, linkMappings } = require('../link-history.cjs');
const mapping = { attempt_id: 'a'.repeat(64), customer_id: '123' };

test('migration validates all exact ID-only mappings before invoking any action', () => {
  for (const mappings of [
    [], [mapping, mapping], [mapping, { ...mapping, customer_id: '01' }],
    [{ ...mapping, customer_id: { $ne: null } }], [{ ...mapping, email: 'synthetic@example.invalid' }],
  ]) {
    let invoked = false;
    assert.throws(() => linkMappings(mappings, () => { invoked = true; }));
    assert.equal(invoked, false);
  }
  assert.deepEqual(validateMappings([mapping]), [mapping]);
});

test('migration uses a private Runtime invocation and stops on an unconfirmed result without leaking output', () => {
  let invocation;
  assert.equal(linkMappings([mapping], (command, args) => {
    invocation = { command, args };
    return JSON.stringify({ statusCode: 200, body: { linked: true, attempt_id: mapping.attempt_id } });
  }), 1);
  assert.equal(invocation.command, 'aio');
  assert.deepEqual(invocation.args, ['runtime', 'action', 'invoke', 'welcome-storage/link-history', '--blocking', '--result',
    '--param', 'attempt_id', mapping.attempt_id, '--param', 'customer_id', '123']);
  assert.throws(() => linkMappings([mapping], () => {
    throw new Error('synthetic-token synthetic@example.invalid');
  }), { message: 'Migration stopped after 0 confirmed links. Check Stage credentials and the private action.' });
  assert.throws(() => linkMappings([mapping], () => JSON.stringify({ statusCode: 503 })), /0 confirmed links/);
  assert.throws(() => linkMappings([mapping], () => 'null'), /0 confirmed links/);
});
