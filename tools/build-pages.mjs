import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const gasUrl = String(process.env.V1458_GAS_WEB_APP_URL || '').trim();
if (!/^https:\/\/script\.google\.com\/macros\/s\/[^/?#]+\/exec$/.test(gasUrl)) {
  throw new Error('V1458_GAS_WEB_APP_URL must be the exact HTTPS Apps Script deployed /exec URL.');
}
const sourceIndex = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const apiToken = "window.BALANG_API_URL = '';";
const previewToken = 'window.BALANG_PREVIEW_MODE = true;';
const apiCount = sourceIndex.split(apiToken).length - 1;
const previewCount = sourceIndex.split(previewToken).length - 1;
if (apiCount !== 2 || previewCount !== 2) {
  throw new Error(`Unexpected V1458 bootstrap configuration occurrences: API=${apiCount}, preview=${previewCount}.`);
}
let deployIndex = sourceIndex.split(apiToken).join(`window.BALANG_API_URL = '${gasUrl}';`);
deployIndex = deployIndex.split(previewToken).join('window.BALANG_PREVIEW_MODE = false;');
if (deployIndex.includes(apiToken) || deployIndex.includes(previewToken)) throw new Error('Production preview flags were not fully replaced.');
const siteDir = path.join(root, '_site');
fs.rmSync(siteDir, { recursive: true, force: true });
fs.mkdirSync(siteDir, { recursive: true });
fs.writeFileSync(path.join(siteDir, 'index.html'), deployIndex, 'utf8');
for (const item of ['assets', 'icons', 'manifest.webmanifest']) {
  fs.cpSync(path.join(root, item), path.join(siteDir, item), { recursive: true });
}
// Publish the one-time local legacy ZIP converter; it is separate from the live V1458 UI.
const migrationToolDir = path.join(siteDir, 'tools');
fs.mkdirSync(migrationToolDir, { recursive: true });
for (const item of ['legacy-import-normalizer.html', 'legacy-import-normalizer.js']) {
  fs.copyFileSync(path.join(root, 'tools', item), path.join(migrationToolDir, item));
}
// Vendor the exact package-lock-pinned zip.js build locally; do not load ZIP/password code from a CDN.
const zipPackageDir = path.join(root, 'tools', 'gas-crypto-build', 'node_modules', '@zip.js', 'zip.js');
const zipPackageJsonPath = path.join(zipPackageDir, 'package.json');
const zipLibrary = path.join(zipPackageDir, 'dist', 'zip.min.js');
if (!fs.existsSync(zipPackageJsonPath) || !fs.existsSync(zipLibrary)) throw new Error('Pinned @zip.js/zip.js package asset is missing. Run npm ci in tools/gas-crypto-build before building Pages.');
const zipPackageJson = JSON.parse(fs.readFileSync(zipPackageJsonPath, 'utf8'));
if (zipPackageJson.version !== '2.25.1') throw new Error(`Unexpected @zip.js/zip.js version: ${zipPackageJson.version}; expected exact 2.25.1.`);
const zipBytes = fs.readFileSync(zipLibrary);
if (zipBytes.length < 50000) throw new Error('Pinned zip.js asset is unexpectedly small; refusing to publish a missing or test-fixture ZIP library.');
const zipSri = 'sha384-' + crypto.createHash('sha384').update(zipBytes).digest('base64');
const zipVendorDir = path.join(migrationToolDir, 'vendor');
fs.mkdirSync(zipVendorDir, { recursive: true });
fs.copyFileSync(zipLibrary, path.join(zipVendorDir, 'zip.min.js'));
const normalizerHtmlPath = path.join(migrationToolDir, 'legacy-import-normalizer.html');
let normalizerHtml = fs.readFileSync(normalizerHtmlPath, 'utf8');
const sriPlaceholder = 'integrity="__V1458_ZIP_SRI__"';
if (normalizerHtml.split(sriPlaceholder).length - 1 !== 1) throw new Error('ZIP normalizer SRI placeholder must occur exactly once.');
normalizerHtml = normalizerHtml.replace(sriPlaceholder, `integrity="${zipSri}"`);
if (/https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/zip\.js/i.test(normalizerHtml)) throw new Error('External zip.js CDN reference is forbidden in the production migration tool.');
fs.writeFileSync(normalizerHtmlPath, normalizerHtml, 'utf8');
const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
const oldCache = "const CACHE = 'balang-v1458-ui';";
if (sw.split(oldCache).length - 1 !== 1) throw new Error('Unexpected service-worker cache version marker.');
const buildId = String(process.env.GITHUB_SHA || 'local').slice(0, 12).replace(/[^a-zA-Z0-9_-]/g, '');
fs.writeFileSync(path.join(siteDir, 'sw.js'), sw.replace(oldCache, `const CACHE = 'balang-v1458-gas-${buildId}';`), 'utf8');
fs.writeFileSync(path.join(siteDir, '.nojekyll'), '', 'utf8');
const digest = crypto.createHash('sha256').update(deployIndex).digest('hex');
fs.writeFileSync(path.join(siteDir, 'BUILD_INFO.txt'), `V1458 GitHub Pages production build\nCommit: ${buildId}\nApps Script API: ${gasUrl}\nindex.html SHA-256: ${digest}\n`, 'utf8');
console.log('PASS: production build points to the configured Apps Script /exec endpoint');
console.log('PASS: preview mode disabled in both V1458 bootstrap blocks');
console.log('PASS: static assets, PWA files and local ZIP migration tool copied to _site');
console.log('PASS: zip.js is vendored locally and protected by a build-generated SHA-384 SRI digest');
