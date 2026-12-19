/* Regression guard for the GitHub Actions AES-GCM bundle verification step. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'build-v1458-gas-crypto.yml'), 'utf8');
assert.match(workflow, /grep\s+-Fq\s+'Status: \*\*PASS\*\*'\s+tools\/gas-crypto-build\/CRYPTO_BUILD_REPORT\.md/, 'GitHub Actions must use fixed-string grep for the literal PASS report heading');
assert.doesNotMatch(workflow, /grep\s+-q\s+'Status: \*\*PASS\*\*'/, 'BRE grep treats the double asterisks as regex operators and incorrectly fails a valid report');
console.log('PASS: crypto workflow verifies literal PASS status with fixed-string grep');

const pagesWorkflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'deploy-pages.yml'), 'utf8');
assert.match(pagesWorkflow, /tools\/legacy-import-normalizer\.html/, 'Pages workflow must redeploy when the normalizer page changes');
assert.match(pagesWorkflow, /tools\/legacy-import-normalizer\.js/, 'Pages workflow must redeploy when the normalizer source changes');
assert.match(pagesWorkflow, /tests\/zipjs_real_smoke\.mjs/, 'Pages workflow must run the actual ZIP.js integration smoke test when the importer changes');
console.log('PASS: GitHub Pages workflow watches both ZIP normalizer files');


// All privileged builds must consume the checked-in lockfile, skip package lifecycle
// scripts, and verify registry signatures/provenance before executing build tools.
const root = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'tools/gas-crypto-build/package.json'), 'utf8'));
const lock = JSON.parse(fs.readFileSync(path.join(root, 'tools/gas-crypto-build/package-lock.json'), 'utf8'));
assert.equal(pkg.devDependencies['@zip.js/zip.js'], '2.25.1');
assert.equal(lock.lockfileVersion, 3);
assert.equal(lock.packages['node_modules/@zip.js/zip.js'].version, '2.25.1');
assert.match(lock.packages['node_modules/@zip.js/zip.js'].resolved, /registry\.npmjs\.org\/@zip\.js\/zip\.js\/-\/zip\.js-2\.25\.1\.tgz$/);
for (const file of ['build-v1458-gas-crypto.yml', 'deploy-pages.yml', 'deploy-apps-script.yml']) {
  const text = fs.readFileSync(path.join(root, '.github/workflows', file), 'utf8');
  assert.match(text, /npm ci --ignore-scripts --no-audit --no-fund/, `${file} must install the exact lockfile without dependency lifecycle scripts`);
  assert.match(text, /npm audit signatures/, `${file} must verify registry signatures/provenance before executing build steps`);
}
const normalizerHtml = fs.readFileSync(path.join(root, 'tools/legacy-import-normalizer.html'), 'utf8');
assert.match(normalizerHtml, /src=\"vendor\/zip\.min\.js\"/);
assert.match(normalizerHtml, /integrity=\"__V1458_ZIP_SRI__\"/);
assert.doesNotMatch(normalizerHtml, /https:\/\/cdnjs\.cloudflare\.com/);
console.log('PASS: build dependencies are version-locked, lifecycle scripts disabled, and npm signatures/provenance required in all CI workflows');
console.log('PASS: migration ZIP library is local-only and its production HTML requires generated SHA-384 SRI');

const backendWorkflow = fs.readFileSync(path.join(root, '.github/workflows/deploy-apps-script.yml'), 'utf8');
assert.match(backendWorkflow, /npm run --prefix tools\/gas-crypto-build build[\s\S]*?npm run --prefix tools\/gas-crypto-build test/, 'backend deploy must build and test the real Noble bundle');
assert.match(backendWorkflow, /cp google\/\*\.gs google\/appsscript\.json gas-src\/[\s\S]*?verify-gas-payload\.mjs google gas-src[\s\S]*?clasp@3\.4\.1 push/, 'backend deploy must verify bundle inclusion before clasp push');
assert.match(backendWorkflow, /verify-gas-deployment\.mjs --mode=bundle/, 'backend deploy must smoke-test the bundle inside Apps Script');
assert.match(backendWorkflow, /if: github\.ref == 'refs\/heads\/main'/, 'production Apps Script deploy must be restricted to main');
assert.match(backendWorkflow, /V1458_GAS_DEPLOYMENT_ID[\s\S]*?V1458_GAS_WEB_APP_URL[\s\S]*?scriptId/, 'backend deploy must validate optional deployment variables and clasp scriptId before pushing');
assert.match(backendWorkflow, /clasp@3\.4\.1 deploy --deploymentId[\s\S]*?clasp@3\.4\.1 deploy --description[\s\S]*?parse-clasp-deployment\.mjs/, 'backend workflow must update an existing Web App or create the first deployment automatically and capture its URL');
assert.match(backendWorkflow, /V1458_DEPLOYMENT_INFO\.txt[\s\S]*?actions\/upload-artifact@v4/, 'backend workflow must publish deployment ID and URL as a retrievable artifact');
assert.doesNotMatch(backendWorkflow, /test -n \"\$V1458_GAS_DEPLOYMENT_ID\"/, 'first backend deployment must not require a pre-existing deployment ID');
assert.match(backendWorkflow, /if \[ -z \"\$V1458_GAS_DEPLOYMENT_ID\" \] && \[ -n \"\$V1458_GAS_WEB_APP_URL\" \]/, 'backend deploy must derive deployment ID from a valid existing URL when only URL is configured');
assert.ok(backendWorkflow.indexOf('actions/upload-artifact@v4') < backendWorkflow.indexOf('verify-gas-deployment.mjs --mode=bundle'), 'deployment info artifact must be saved even when the post-deploy readiness probe fails');
assert.match(pagesWorkflow, /verify-gas-deployment\.mjs --mode=production[\s\S]*?tools\/build-pages\.mjs/, 'Pages must check production readiness before building/publishing');
console.log('PASS: backend auto-builds and pushes the Noble bundle; Pages are gated on live Apps Script readiness');

