const REQUIRED_VALUES = [
  'CLIENTID', 'CLIENTSECRET', 'TECHNICALACCID', 'TECHNICALACCEMAIL', 'IMSORGID', 'SCOPES',
  'AIO_RUNTIME_NAMESPACE', 'AIO_RUNTIME_AUTH',
  'AIO_PROJECT_ID', 'AIO_PROJECT_NAME', 'AIO_PROJECT_TITLE',
  'AIO_PROJECT_ORG_ID', 'AIO_PROJECT_ORG_NAME', 'AIO_PROJECT_ORG_IMS__ORG__ID',
  'AIO_PROJECT_WORKSPACE_ID', 'AIO_PROJECT_WORKSPACE_NAME', 'AIO_PROJECT_WORKSPACE_TITLE',
  'AIO_PROJECT_WORKSPACE_DETAILS_SERVICES', 'WELCOME_CUSTOMER_KEY_SECRET',
];

function validateWelcomeSecret(env) {
  if (typeof env.WELCOME_CUSTOMER_KEY_SECRET !== 'string' ||
      env.WELCOME_CUSTOMER_KEY_SECRET.trim().length < 32) {
    throw new Error('WELCOME_CUSTOMER_KEY_SECRET must have at least 32 characters. Deploy through the configured GitHub Environment; do not replace the existing customer-key secret.');
  }
}

function validateDeploy(env, workspace) {
  if (!['Stage', 'Production'].includes(workspace)) {
    throw new Error('Specify Stage or Production as the deployment target');
  }
  for (const name of REQUIRED_VALUES) {
    if (typeof env[name] !== 'string' || !env[name].trim()) {
      throw new Error(`Missing deployment setting: ${name}. Configure it in the job's GitHub Environment.`);
    }
  }
  if (!/^[A-Za-z0-9]+@AdobeOrg$/.test(env.IMSORGID) ||
      env.AIO_PROJECT_ORG_IMS__ORG__ID !== env.IMSORGID) {
    throw new Error('The IMS organization setting must match IMSORGID, not the numeric organization ID');
  }
  for (const name of ['AIO_PROJECT_ID', 'AIO_PROJECT_ORG_ID', 'AIO_PROJECT_WORKSPACE_ID']) {
    if (!/^\d+$/.test(env[name])) throw new Error(`Invalid numeric deployment setting: ${name}`);
  }
  if (env.AIO_PROJECT_WORKSPACE_NAME !== workspace ||
      !new RegExp(`^[a-z0-9-]+-${workspace.toLowerCase()}$`).test(env.AIO_RUNTIME_NAMESPACE)) {
    throw new Error('The configured workspace and Runtime namespace do not match the deployment target');
  }
  if (!/^[^:\s]+:[^:\s]+$/.test(env.AIO_RUNTIME_AUTH)) {
    throw new Error('AIO_RUNTIME_AUTH must contain the complete namespace credential');
  }
  validateWelcomeSecret(env);
  const scopes = env.SCOPES.split(',').map(scope => scope.trim());
  for (const scope of ['adobeio_api', 'adobeio.abdata.read', 'adobeio.abdata.write', 'adobeio.abdata.manage']) {
    if (!scopes.includes(scope)) throw new Error(`SCOPES is missing required deployment scope: ${scope}`);
  }
  let services;
  try {
    services = JSON.parse(env.AIO_PROJECT_WORKSPACE_DETAILS_SERVICES);
  } catch {
    throw new Error('AIO_PROJECT_WORKSPACE_DETAILS_SERVICES must be valid JSON');
  }
  if (!Array.isArray(services)) {
    throw new Error('AIO_PROJECT_WORKSPACE_DETAILS_SERVICES must be a services array');
  }
  for (const code of ['AdobeIOManagementAPISDK', 'AppBuilderDataServicesSDK']) {
    if (!services.some(service => service && service.code === code)) {
      throw new Error(`The deployment workspace is missing required API: ${code}`);
    }
  }
}

module.exports = { validateDeploy, validateWelcomeSecret };

if (require.main === module) {
  try {
    if (process.argv[2] === '--welcome-secret-only') {
      require('@adobe/aio-lib-core-config').dotenv();
      validateWelcomeSecret(process.env);
      console.log('Welcome customer-key secret configured; value not displayed.');
    } else {
      validateDeploy(process.env, process.argv[2]);
      console.log('Deployment credentials, project metadata, workspace, and required APIs validated.');
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
