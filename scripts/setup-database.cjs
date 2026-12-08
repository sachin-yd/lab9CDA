const { execFileSync } = require('node:child_process');

try {
  const output = execFileSync('aio', [
    'runtime', 'action', 'invoke', 'welcome-storage/setup', '--blocking', '--result',
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const result = JSON.parse(output);
  if (result.statusCode !== 200 || result.body?.configured !== true) {
    throw new Error('Database setup action did not succeed');
  }
  console.log('Welcome delivery database indexes configured in amer.');
} catch {
  console.error('Welcome database setup failed. Check the selected workspace, Data Services API, and setup action activation.');
  process.exitCode = 1;
}
