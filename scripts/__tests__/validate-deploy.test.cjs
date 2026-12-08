const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const YAML = require('yaml');
const { validateDeploy } = require('../validate-deploy.cjs');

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

test('the real Commerce post-deploy hook reproduces missing metadata and accepts the complete workflow context', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'welcome-deploy-test-'));
  try {
    fs.writeFileSync(path.join(folder, 'package.json'), '{"name":"synthetic-app","version":"1.0.0"}');
    fs.writeFileSync(path.join(folder, 'app.config.yaml'), 'application:\n  runtimeManifest:\n    packages: {}\n');
    fs.writeFileSync(path.join(folder, 'app.commerce.config.cjs'), `module.exports = {
      metadata: { id: 'synthetic-app', displayName: 'Synthetic App', version: '1.0.0', description: 'Synthetic app' }
    };`);
    const preload = path.join(folder, 'intercept.cjs');
    fs.writeFileSync(preload, `
      const fs = require('node:fs');
      const ims = require(${JSON.stringify(require.resolve('@adobe/aio-lib-ims'))});
      ims.getToken = async () => 'synthetic-access-token';
      ims.context.getCurrent = async () => 'cli';
      globalThis.fetch = async (input, options) => {
        const request = new Request(input, options);
        if (request.url !== 'https://synthetic-app-stage.adobeioruntime.net/api/v1/web/app-management/installation' ||
            request.method !== 'POST') throw new Error('Unexpected request; network access is forbidden');
        const body = await request.json();
        const fields = ['consumerOrgId', 'orgName', 'projectId', 'projectName',
          'projectTitle', 'workspaceId', 'workspaceName', 'workspaceTitle'];
        const missing = fields.filter(field => typeof body.appData[field] !== 'string' || !body.appData[field].trim());
        const headerPresent = request.headers.get('x-gw-ims-org-id') === 'synthetic@AdobeOrg';
        fs.writeFileSync(process.env.TEST_REQUEST_FILE, JSON.stringify({
          appData: body.appData, missing, headerPresent,
          authorizationPresent: request.headers.get('Authorization') === 'Bearer synthetic-access-token'
        }));
        return new Response(JSON.stringify(!headerPresent ? { error: 'missing IMS org header' }
          : missing.length ? { message: 'Invalid request body', issues: missing }
          : { reason: 'not-associated' }), {
          status: !headerPresent ? 401 : missing.length ? 400 : 409,
          headers: { 'Content-Type': 'application/json' }
        });
      };
    `);
    const requestFile = path.join(folder, 'request.json');
    const cli = path.join(repo, 'node_modules/@adobe/aio-commerce-lib-app/bin/cli.mjs');
    const complete = fixture();
    const original = { ...complete };
    for (const name of ['AIO_PROJECT_ORG_IMS__ORG__ID', 'AIO_PROJECT_ORG_NAME',
      'AIO_PROJECT_TITLE', 'AIO_PROJECT_WORKSPACE_TITLE']) delete original[name];
    const headerOnly = { ...original, AIO_PROJECT_ORG_IMS__ORG__ID: complete.IMSORGID };
    for (const [env, expectedStatus] of [[original, 401], [headerOnly, 400], [complete, 409]]) {
      const result = spawnSync(process.execPath, ['--require', preload, cli, 'hooks', 'post-app-deploy'], {
        cwd: folder,
        env: {
          PATH: process.env.PATH,
          HOME: folder,
          AIO_CONFIG_FILE: path.join(folder, 'no-global-config'),
          EXTENSION: 'extensibility/1',
          TEST_REQUEST_FILE: requestFile,
          ...env,
        },
        encoding: 'utf8',
        timeout: 20000,
      });
      assert.equal(result.error, undefined);
      assert.equal(result.status, expectedStatus === 409 ? 0 : 1, result.stderr);
      const request = JSON.parse(fs.readFileSync(requestFile, 'utf8'));
      assert.equal(request.headerPresent, expectedStatus !== 401);
      assert.equal(request.authorizationPresent, true);
      if (expectedStatus === 409) {
        assert.deepEqual(request.missing, []);
        assert.equal(request.appData.orgName, complete.AIO_PROJECT_ORG_NAME);
        assert.equal(request.appData.projectTitle, complete.AIO_PROJECT_TITLE);
        assert.equal(request.appData.workspaceTitle, complete.AIO_PROJECT_WORKSPACE_TITLE);
        assert.match(result.stdout, /not-associated/);
      } else {
        assert.deepEqual(request.missing, ['orgName', 'projectTitle', 'workspaceTitle']);
        assert.match(result.stderr, new RegExp(`HTTP ${expectedStatus}`));
      }
    }
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});
