const { readFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');

function validateMappings(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 1000) {
    throw new Error('Provide 1 to 1000 verified attempt/customer mappings.');
  }
  const attempts = new Set();
  return value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item) ||
        Object.keys(item).some(key => !['attempt_id', 'customer_id'].includes(key)) ||
        typeof item.attempt_id !== 'string' || !/^[a-f0-9]{64}$/.test(item.attempt_id) ||
        typeof item.customer_id !== 'string' || !/^[1-9]\d{0,15}$/.test(item.customer_id) ||
        !Number.isSafeInteger(Number(item.customer_id)) || attempts.has(item.attempt_id)) {
      throw new Error('Invalid or repeated mapping; use only attempt_id and a canonical customer_id.');
    }
    attempts.add(item.attempt_id);
    return { attempt_id: item.attempt_id, customer_id: item.customer_id };
  });
}

function linkMappings(mappings, invoke = execFileSync) {
  const validated = validateMappings(mappings);
  let linked = 0;
  for (const item of validated) {
    let result;
    try {
      result = JSON.parse(invoke('aio', [
        'runtime', 'action', 'invoke', 'welcome-storage/link-history', '--blocking', '--result',
        '--param', 'attempt_id', item.attempt_id, '--param', 'customer_id', item.customer_id,
      ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
    } catch {
      throw new Error(`Migration stopped after ${linked} confirmed links. Check Stage credentials and the private action.`);
    }
    if (!result || typeof result !== 'object' || result.statusCode !== 200 ||
        result.body?.linked !== true || result.body?.attempt_id !== item.attempt_id) {
      throw new Error(`Migration stopped after ${linked} confirmed links. Verify the mapping and inspect bounded action errors.`);
    }
    linked++;
  }
  return linked;
}

module.exports = { validateMappings, linkMappings };
if (require.main === module) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: node scripts/link-history.cjs /absolute/path/to/verified-mappings.json');
    let mappings;
    try {
      const source = readFileSync(process.argv[2], 'utf8');
      if (source.length > 200000) throw new Error('oversized');
      mappings = JSON.parse(source);
    } catch {
      throw new Error('Cannot read verified mappings. Use a JSON file containing only attempt/customer IDs.');
    }
    console.log(`Confirmed ${linkMappings(mappings)} customer-history links. No notifications were sent.`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
