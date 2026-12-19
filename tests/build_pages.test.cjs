/* Test the production-only GitHub Pages transformer without deploying anything. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const root = path.join(__dirname, '..');
const zipPackageAsset = path.join(root, 'tools', 'gas-crypto-build', 'node_modules', '@zip.js', 'zip.js', 'dist', 'zip.min.js');
let createdFixture = false;
if (!fs.existsSync(zipPackageAsset)) {
  const packageDir = path.dirname(path.dirname(zipPackageAsset));
  fs.mkdirSync(path.dirname(zipPackageAsset), { recursive: true });
  fs.writeFileSync(path.join(packageDir, 'package.json'), JSON.stringify({ name: '@zip.js/zip.js', version: '2.25.1' }), 'utf8');
  fs.writeFileSync(zipPackageAsset, '/* deterministic ZIP library fixture for build test only */\n' + 'window.zip = window.zip || {};\n'.repeat(5000), 'utf8');
  createdFixture = true;
}
const zipBytes = fs.readFileSync(zipPackageAsset);
const expectedSri = 'sha384-' + crypto.createHash('sha384').update(zipBytes).digest('base64');
const output = spawnSync(process.execPath, [path.join(root, 'tools/build-pages.mjs')], {
  cwd: root, encoding: 'utf8',
  env: { ...process.env, V1458_GAS_WEB_APP_URL: 'https://script.google.com/macros/s/AKfycbxV1458TESTDEPLOYMENT/exec', GITHUB_SHA: 'abcdef0123456789' }
});
assert.equal(output.status, 0, output.stdout + output.stderr);
const html = fs.readFileSync(path.join(root, '_site/index.html'), 'utf8');
assert.equal((html.match(/window\.BALANG_API_URL = 'https:\/\/script\.google\.com\/macros\/s\/AKfycbxV1458TESTDEPLOYMENT\/exec';/g) || []).length, 2);
assert.equal((html.match(/window\.BALANG_PREVIEW_MODE = false;/g) || []).length, 3);
assert.equal(html.includes("window.BALANG_PREVIEW_MODE = true;"), false);
assert.ok(fs.existsSync(path.join(root, '_site/sw.js')));
assert.ok(fs.existsSync(path.join(root, '_site/assets/logo-doan.png')));
assert.ok(fs.existsSync(path.join(root, '_site/icons/icon-192.png')));
assert.ok(fs.existsSync(path.join(root, '_site/manifest.webmanifest')));
assert.ok(fs.existsSync(path.join(root, '_site/tools/legacy-import-normalizer.html')));
assert.ok(fs.existsSync(path.join(root, '_site/tools/legacy-import-normalizer.js')));
const builtNormalizer = fs.readFileSync(path.join(root, '_site/tools/legacy-import-normalizer.html'), 'utf8');
assert.ok(builtNormalizer.includes(`integrity=\"${expectedSri}\"`), 'locally vendored zip.js must carry a build-generated SHA-384 SRI hash');
assert.equal(builtNormalizer.includes('__V1458_ZIP_SRI__'), false, 'SRI placeholder must not be published');
assert.equal(builtNormalizer.includes('cdnjs.cloudflare.com/ajax/libs/zip.js'), false, 'production normalizer must not load zip.js from CDN');
assert.deepEqual(fs.readFileSync(path.join(root, '_site/tools/vendor/zip.min.js')), zipBytes, 'pinned zip.js asset must be copied byte-for-byte');
const builtSw = fs.readFileSync(path.join(root, '_site/sw.js'), 'utf8');
assert.match(builtSw, /balang-v1458-gas-abcdef012345/);
assert.match(builtSw, /key\.startsWith\(CACHE_PREFIX\)/, 'Production service worker must only clean up V1458 cache entries');
if (createdFixture) fs.rmSync(path.join(root, 'tools', 'gas-crypto-build', 'node_modules'), { recursive: true, force: true });
console.log('PASS: GitHub Pages build replaces both API URL and preview-mode bootstrap blocks');
console.log('PASS: static assets, icons, PWA manifest, versioned service worker and migration ZIP tool are published');
