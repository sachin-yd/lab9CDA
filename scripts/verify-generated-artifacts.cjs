const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');

function verifyGeneratedArtifacts(root = process.cwd()) {
  const git = (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  const packageFile = path.join(root, 'package.json');
  const originalImports = JSON.parse(fs.readFileSync(packageFile, 'utf8')).imports;
  const reviewedImports = JSON.parse(git(['show', 'HEAD:package.json'])).imports;
  const cli = path.join(path.dirname(require.resolve('@adobe/aio-commerce-lib-app/package.json')), 'bin/cli.mjs');
  const generated = spawnSync(process.execPath, [cli, 'generate', 'all'], {
    cwd: root, encoding: 'utf8', timeout: 120000,
  });
  if (generated.error || generated.status !== 0) {
    throw new Error('Adobe artifact generation failed. Run npx --no-install aio-commerce-lib-app generate all for details.');
  }

  const generatedImports = JSON.parse(fs.readFileSync(packageFile, 'utf8')).imports;
  if (!isDeepStrictEqual(originalImports, generatedImports) ||
      !isDeepStrictEqual(reviewedImports, generatedImports)) {
    throw new Error('Generated package import aliases changed. Review and commit the regenerated package.json.');
  }

  const paths = [':(glob)src/**/.generated/**', ':(glob)src/**/ext.config.yaml'];
  const changed = git(['diff', '--name-only', 'HEAD', '--', ...paths]).trim();
  const untracked = git(['ls-files', '--others', '--', ...paths]).trim();
  if (changed || untracked) {
    throw new Error(`Generated artifacts differ from the reviewed commit. Review and commit regenerated files:\n${[changed, untracked].filter(Boolean).join('\n')}`);
  }
}

if (require.main === module) {
  try {
    verifyGeneratedArtifacts();
    console.log('Generated App Management artifacts match app.commerce.config and the reviewed commit.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { verifyGeneratedArtifacts };
