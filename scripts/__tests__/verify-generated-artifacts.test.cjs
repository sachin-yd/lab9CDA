const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const YAML = require('yaml');
const { verifyGeneratedArtifacts } = require('../verify-generated-artifacts.cjs');

const repo = path.resolve(__dirname, '../..');
const cli = path.join(path.dirname(require.resolve('@adobe/aio-commerce-lib-app/package.json')), 'bin/cli.mjs');
const generatedDir = 'src/commerce-extensibility-1/.generated';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'welcome-artifacts-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const config = {
    metadata: { id: 'synthetic-app', displayName: 'Synthetic App', description: 'Synthetic app', version: '1.0.0' },
  };
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"synthetic-app","version":"1.0.0"}');
  fs.writeFileSync(path.join(root, 'app.commerce.config.mjs'), `export default ${JSON.stringify(config)};`);
  // The SDK removes its initial scaffold's leading blank line on regeneration.
  for (let pass = 0; pass < 2; pass++) {
    const generation = spawnSync(process.execPath, [cli, 'generate', 'all'], { cwd: root, encoding: 'utf8' });
    assert.equal(generation.status, 0, generation.stderr);
  }
  git('init', '--quiet');
  git('add', '.');
  const commit = () => git('-c', 'user.name=CI Test', '-c', 'user.email=ci-test@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m',
    'Generated test fixture\n\nCo-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>');
  commit();
  return { root, git, commit, config };
}

test('artifact verification accepts official output and rejects a stale committed manifest after a config change', (t) => {
  const { root, git, commit, config } = fixture(t);
  verifyGeneratedArtifacts(root);
  config.metadata.displayName = 'Changed Synthetic App';
  fs.writeFileSync(path.join(root, 'app.commerce.config.mjs'), `export default ${JSON.stringify(config)};`);
  git('add', 'app.commerce.config.mjs');
  commit();
  assert.throws(() => verifyGeneratedArtifacts(root), /app\.commerce\.manifest\.json/);
});

test('artifact verification rejects a modified committed App Management action', (t) => {
  const { root, git, commit } = fixture(t);
  const action = `${generatedDir}/actions/app-management/installation.js`;
  fs.appendFileSync(path.join(root, action), '\nexport const unexpected = true;\n');
  git('add', action);
  commit();
  assert.throws(() => verifyGeneratedArtifacts(root), /installation\.js/);
});

test('artifact verification rejects generated files missing from the reviewed commit, including ignored files', (t) => {
  const { root, git, commit } = fixture(t);
  git('rm', `${generatedDir}/actions/app-management/association.js`);
  fs.writeFileSync(path.join(root, '.gitignore'), `${generatedDir}/actions/app-management/association.js\n`);
  git('add', '.gitignore');
  commit();
  assert.throws(() => verifyGeneratedArtifacts(root), /association\.js/);
});

test('artifact verification fails explicitly on invalid config and stale package aliases', (t) => {
  const { root, git, commit } = fixture(t);
  const packageFile = path.join(root, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(packageFile, 'utf8'));
  pkg.imports['#app.commerce.config'] = './wrong-config.js';
  fs.writeFileSync(packageFile, JSON.stringify(pkg));
  git('add', 'package.json');
  commit();
  const buildGeneration = spawnSync(process.execPath, [cli, 'generate', 'all'], { cwd: root, encoding: 'utf8' });
  assert.equal(buildGeneration.status, 0, buildGeneration.stderr);
  assert.throws(() => verifyGeneratedArtifacts(root), /import aliases changed/);
  fs.writeFileSync(path.join(root, 'app.commerce.config.mjs'), 'export default {};');
  const result = spawnSync(process.execPath, [path.join(repo, 'scripts/verify-generated-artifacts.cjs')], {
    cwd: root, encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Adobe artifact generation failed/);
});

test('workflow gates scan without workspace secrets and verify artifacts before every deployment', () => {
  const read = (file) => YAML.parse(fs.readFileSync(path.join(repo, '.github/workflows', file), 'utf8'));
  const scan = read('secret_scan.yml');
  assert.ok(scan.on.workflow_call !== undefined);
  const scanner = scan.jobs.scan;
  assert.equal(scanner.environment, undefined);
  assert.equal(JSON.stringify(scan).includes('secrets.'), false);
  assert.equal(scanner.steps.find(step => step.uses?.startsWith('actions/checkout@')).with['fetch-depth'], 0);
  assert.ok(scanner.steps.some(step => step.run?.includes('gitleaks git . --redact --no-banner')));
  for (const file of ['pr_test.yml', 'deploy_stage.yml', 'deploy_prod.yml']) {
    const workflow = read(file);
    assert.equal(workflow.jobs['secret-scan'].uses, './.github/workflows/secret_scan.yml');
    const job = file === 'pr_test.yml' ? workflow.jobs.checks : workflow.jobs.deploy;
    assert.equal(job.needs, 'secret-scan');
    const verify = job.steps.findIndex(step => step.run === 'npm run verify:artifacts');
    const build = job.steps.findIndex(step => step.with?.command === 'build');
    assert.ok(verify > build && build >= 0);
    if (file !== 'pr_test.yml') {
      assert.ok(job.steps.findIndex(step => step.with?.command === 'deploy') > verify);
    } else {
      assert.equal(job.environment, undefined);
      assert.equal(JSON.stringify(job).includes('secrets.'), false);
      assert.match(workflow.jobs.test.if, /head\.repo\.full_name == github\.repository/);
    }
  }
});
