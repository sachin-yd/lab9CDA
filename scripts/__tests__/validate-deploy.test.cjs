const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const YAML = require('yaml');
const { validateDeploy, validateWelcomeSecret } = require('../validate-deploy.cjs');

const repo = path.resolve(__dirname, '../..');
const fixture = (workspace = 'Stage') => ({
  CLIENTID: 'synthetic-client',
  CLIENTSECRET: 'synthetic-client-secret',
  TECHNICALACCID: 'synthetic-account',
  TECHNICALACCEMAIL: 'synthetic-account@techacct.adobe.com',
  IMSORGID: 'synthetic@AdobeOrg',
  SCOPES: 'adobeio_api,adobeio.abdata.read,adobeio.abdata.write,adobeio.abdata.manage',
  AIO_RUNTIME_NAMESPACE: `synthetic-app-${workspace.toLowerCase()}`,
  AIO_RUNTIME_AUTH: 'synthetic-key:synthetic-value',
  AIO_PROJECT_ID: '123',
  AIO_PROJECT_NAME: 'synthetic-app',
  AIO_PROJECT_TITLE: 'Synthetic Display Title',
  AIO_PROJECT_ORG_ID: '456',
  AIO_PROJECT_ORG_NAME: 'Synthetic Organization',
  AIO_PROJECT_ORG_IMS__ORG__ID: 'synthetic@AdobeOrg',
  AIO_PROJECT_WORKSPACE_ID: '789',
  AIO_PROJECT_WORKSPACE_NAME: workspace,
  AIO_PROJECT_WORKSPACE_TITLE: `Synthetic ${workspace} Title`,
  AIO_PROJECT_WORKSPACE_DETAILS_SERVICES: JSON.stringify([
    { code: 'AdobeIOManagementAPISDK' }, { code: 'AppBuilderDataServicesSDK' },
  ]),
  WELCOME_CUSTOMER_KEY_SECRET: 'synthetic-customer-key-'.repeat(3),
});

test('deployment preflight accepts complete Stage and Production contexts with distinct display titles', () => {
  for (const workspace of ['Stage', 'Production']) validateDeploy(fixture(workspace), workspace);
});

test('the deployment hook rejects missing or short customer-key secrets without displaying values', () => {
  for (const value of [undefined, '', ' ', 'synthetic-short-secret']) {
    assert.throws(() => validateWelcomeSecret({ WELCOME_CUSTOMER_KEY_SECRET: value }), error =>
      error.message.includes('WELCOME_CUSTOMER_KEY_SECRET') &&
      !error.message.includes('synthetic-short-secret'));
  }
  validateWelcomeSecret({ WELCOME_CUSTOMER_KEY_SECRET: fixture().WELCOME_CUSTOMER_KEY_SECRET });
});

test('both deployment entrypoints guard the secret, including local and extension-only deployment', () => {
  const expected = 'node scripts/validate-deploy.cjs --welcome-secret-only';
  const app = YAML.parse(fs.readFileSync(path.join(repo, 'app.config.yaml'), 'utf8'));
  const extension = YAML.parse(fs.readFileSync(path.join(repo, 'src/commerce-extensibility-1/ext.config.yaml'), 'utf8'));
  assert.equal(app.application.hooks['pre-app-deploy'], expected);
  assert.equal(extension.hooks['pre-app-deploy'], expected);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'welcome-secret-guard-'));
  try {
    const environment = { PATH: process.env.PATH, HOME: folder, AIO_CONFIG_FILE: path.join(folder, 'aio-config') };
    const script = path.join(repo, 'scripts/validate-deploy.cjs');
    const invoke = (env) => spawnSync(process.execPath, [script, '--welcome-secret-only'], {
      cwd: folder, env, encoding: 'utf8',
    });
    const missing = invoke(environment);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /WELCOME_CUSTOMER_KEY_SECRET/);
    const secret = fixture().WELCOME_CUSTOMER_KEY_SECRET;
    fs.writeFileSync(path.join(folder, '.env'), `WELCOME_CUSTOMER_KEY_SECRET=${secret}\n`);
    const configured = invoke(environment);
    assert.equal(configured.status, 0, configured.stderr);
    assert.equal(`${configured.stdout}${configured.stderr}`.includes(secret), false);
    fs.writeFileSync(path.join(folder, '.env'), 'WELCOME_CUSTOMER_KEY_SECRET=short-local-value\n');
    const github = invoke({ ...environment, WELCOME_CUSTOMER_KEY_SECRET: secret });
    assert.equal(github.status, 0, github.stderr);
    assert.equal(`${github.stdout}${github.stderr}`.includes(secret), false);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test('deployment preflight rejects the missing labels that caused the upgrade HTTP 400', () => {
  for (const name of ['AIO_PROJECT_ORG_NAME', 'AIO_PROJECT_TITLE', 'AIO_PROJECT_WORKSPACE_TITLE']) {
    for (const value of [undefined, '']) {
      assert.throws(() => validateDeploy({ ...fixture(), [name]: value }, 'Stage'),
        { message: `Missing deployment setting: ${name}. Configure it in the job's GitHub Environment.` });
    }
  }
});

test('deployment preflight rejects credential, scope, API, and target mismatches without exposing values', () => {
  const invalid = [
    { CLIENTSECRET: '' },
    { AIO_PROJECT_ORG_IMS__ORG__ID: '456' },
    { AIO_PROJECT_ID: 'not-an-id' },
    { AIO_RUNTIME_NAMESPACE: 'synthetic-app-production' },
    { AIO_PROJECT_WORKSPACE_NAME: 'Production' },
    { AIO_RUNTIME_AUTH: 'synthetic-value-without-colon' },
    { WELCOME_CUSTOMER_KEY_SECRET: 'short-synthetic-value' },
    { SCOPES: 'adobeio_api' },
    { AIO_PROJECT_WORKSPACE_DETAILS_SERVICES: 'synthetic-invalid-json' },
    { AIO_PROJECT_WORKSPACE_DETAILS_SERVICES: '{}' },
    { AIO_PROJECT_WORKSPACE_DETAILS_SERVICES: '[{"code":"AdobeIOManagementAPISDK"}]' },
  ];
  for (const override of invalid) {
    assert.throws(() => validateDeploy({ ...fixture(), ...override }, 'Stage'), (error) => {
      for (const value of ['synthetic-client-secret', 'short-synthetic-value', 'synthetic-invalid-json']) {
        assert.equal(error.message.includes(value), false);
      }
      return true;
    });
  }
  assert.throws(() => validateDeploy(fixture(), 'Unknown'));
});

test('both workflows supply the complete validated context to the Adobe Deploy step', () => {
  for (const [file, workspace] of [['deploy_stage.yml', 'Stage'], ['deploy_prod.yml', 'Production']]) {
    const workflow = YAML.parse(fs.readFileSync(path.join(repo, '.github/workflows', file), 'utf8'));
    const steps = workflow.jobs.deploy.steps;
    const preflight = steps.find(step => step.run === `node scripts/validate-deploy.cjs ${workspace}`);
    const deploy = steps.find(step => step.with?.command === 'deploy');
    const settings = fixture(workspace);
    function resolveEnvironment(environment) {
      return Object.fromEntries(Object.entries(environment).map(([key, expression]) => {
        const match = expression.match(/^\$\{\{ (secrets|vars)\.([A-Z_]+) \}\}$/);
        assert.ok(match, 'Deployment configuration must reference GitHub Environment settings');
        return [key, settings[match[2]]];
      }));
    }
    assert.ok(preflight && deploy);
    assert.ok(steps.indexOf(preflight) < steps.findIndex(step => step.with?.command === 'oauth_sts'));
    validateDeploy(resolveEnvironment(preflight.env), workspace);
    const effectiveDeploy = resolveEnvironment(deploy.env);
    validateDeploy({ ...settings, ...effectiveDeploy }, workspace);
    for (const name of ['AIO_PROJECT_ORG_NAME', 'AIO_PROJECT_TITLE', 'AIO_PROJECT_WORKSPACE_TITLE',
      'AIO_PROJECT_ORG_IMS__ORG__ID']) {
      assert.equal(effectiveDeploy[name], settings[name]);
    }
  }
});

test('the real SDK upgrade hook authenticates workspace discovery and plans a manual upgrade without executing it', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'welcome-deploy-test-'));
  try {
    fs.writeFileSync(path.join(folder, 'package.json'), '{"name":"synthetic-app","version":"1.0.0"}');
    fs.writeFileSync(path.join(folder, 'app.config.yaml'), 'application:\n  runtimeManifest:\n    packages: {}\n');
    fs.writeFileSync(path.join(folder, 'app.commerce.config.cjs'), `module.exports = {
      metadata: { id: 'synthetic-app', displayName: 'Synthetic App', version: '1.1.0',
        upgradeMode: 'manual', description: 'Synthetic app' }
    };`);
    const preload = path.join(folder, 'intercept.cjs');
    fs.writeFileSync(preload, `
      const fs = require('node:fs');
      const ims = require(${JSON.stringify(require.resolve('@adobe/aio-lib-ims'))});
      ims.getToken = async () => 'synthetic-access-token';
      ims.context.getCurrent = async () => 'cli';
      globalThis.fetch = async (input, options) => {
        const request = new Request(input, options);
        const url = new URL(request.url);
        if (url.origin !== 'https://app-management.api.commerce.adobe.com')
          throw new Error('Unexpected request; network access is forbidden');
        const requests = fs.existsSync(process.env.TEST_REQUEST_FILE)
          ? JSON.parse(fs.readFileSync(process.env.TEST_REQUEST_FILE, 'utf8')) : [];
        const headerPresent = request.headers.get('x-org-id') === 'synthetic@AdobeOrg';
        requests.push({
          path: url.pathname, method: request.method, headerPresent,
          commerceUrl: request.headers.get('x-ac-url'), commerceEnv: request.headers.get('x-ac-env'),
          authorizationPresent: request.headers.get('Authorization') === 'Bearer synthetic-access-token'
        });
        fs.writeFileSync(process.env.TEST_REQUEST_FILE, JSON.stringify(requests));
        let body;
        let status = 200;
        if (!headerPresent) {
          body = { message: 'Missing IMS organization header', code: 'unauthorized' };
          status = 401;
        } else if (request.method === 'GET' &&
          url.pathname === '/v1/workspaces/' + process.env.AIO_PROJECT_WORKSPACE_ID + '/extensions') {
          body = process.env.TEST_RESPONSE_MODE === 'unassociated' ? [] : [
            { id: 'synthetic-extension', scope: {
              commerceBaseUrl: 'https://synthetic-commerce.example.invalid',
              commerceEnv: 'paas', workspaceId: process.env.AIO_PROJECT_WORKSPACE_ID, workspaceName: 'Stage'
            } }
          ];
        } else if (request.method === 'POST' && url.pathname === '/v1/extensions/synthetic-extension/upgrades/preview') {
          body = { plan: { id: 'synthetic-plan', issues: [], operation: 'upgrade',
            sourceVersion: '1.0.0', targetVersion: '1.1.0' } };
        } else throw new Error('Unexpected request; execution and other network access are forbidden');
        return new Response(JSON.stringify(body), {
          status, headers: { 'Content-Type': 'application/json' }
        });
      };
    `);
    const requestFile = path.join(folder, 'request.json');
    const cli = path.join(repo, 'node_modules/@adobe/aio-commerce-lib-app/bin/cli.mjs');
    const complete = fixture();
    const missingOrg = { ...complete };
    delete missingOrg.AIO_PROJECT_ORG_IMS__ORG__ID;
    for (const [env, mode] of [[missingOrg, 'unauthorized'], [complete, 'unassociated'], [complete, 'manual']]) {
      if (fs.existsSync(requestFile)) fs.unlinkSync(requestFile);
      const result = spawnSync(process.execPath, ['--require', preload, cli, 'hooks', 'post-app-deploy'], {
        cwd: folder,
        env: {
          PATH: process.env.PATH,
          HOME: folder,
          AIO_CONFIG_FILE: path.join(folder, 'no-global-config'),
          AIO_CLI_ENV: 'prod',
          EXTENSION: 'extensibility/1',
          TEST_REQUEST_FILE: requestFile,
          TEST_RESPONSE_MODE: mode,
          ...env,
        },
        encoding: 'utf8',
        timeout: 20000,
      });
      assert.equal(result.error, undefined);
      assert.equal(result.status, mode === 'unauthorized' ? 1 : 0, result.stderr);
      assert.ok(fs.existsSync(requestFile), result.stderr || result.stdout);
      const requests = JSON.parse(fs.readFileSync(requestFile, 'utf8'));
      assert.equal(requests[0].path, `/v1/workspaces/${complete.AIO_PROJECT_WORKSPACE_ID}/extensions`);
      assert.equal(requests[0].method, 'GET');
      for (const request of requests) {
        assert.equal(request.headerPresent, mode !== 'unauthorized');
        assert.equal(request.authorizationPresent, true);
      }
      if (mode === 'manual') {
        assert.equal(requests.length, 2);
        assert.equal(requests[1].path, '/v1/extensions/synthetic-extension/upgrades/preview');
        assert.equal(requests[1].method, 'POST');
        assert.equal(requests[1].commerceUrl, 'https://synthetic-commerce.example.invalid');
        assert.equal(requests[1].commerceEnv, 'paas');
        assert.match(result.stdout, /will not be executed/);
      } else if (mode === 'unassociated') {
        assert.equal(requests.length, 1);
        assert.match(result.stdout, /not-associated/);
      } else {
        assert.equal(requests.length, 1);
        assert.match(result.stderr, /Missing IMS organization header/);
      }
    }
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});
