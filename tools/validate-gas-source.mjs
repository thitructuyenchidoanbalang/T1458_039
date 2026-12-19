import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const googleDir = path.join(root, 'google');
const manifestPath = path.join(googleDir, 'appsscript.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
if (manifest.runtimeVersion !== 'V8') throw new Error('Apps Script manifest must use V8 runtime.');
if (!manifest.webapp || manifest.webapp.executeAs !== 'USER_DEPLOYING' || manifest.webapp.access !== 'ANYONE_ANONYMOUS') {
  throw new Error('V1458 Web App must run as the deploying owner and accept anonymous visitors for the website login.');
}

const gsFiles = fs.readdirSync(googleDir)
  .filter(name => name.endsWith('.gs'))
  .sort();
if (!['V1458_CRYPTO.gs','V1458_DATABASE.gs','V1458_HTTP_ENTRY.gs','V1458_BUSINESS.gs','V1458_DRIVE.gs','V1458_IMPORT.gs','V1458_CRYPTO_TESTS.gs','V1458_ASSISTANT.gs'].every(name => gsFiles.includes(name))) {
  throw new Error('Missing required V1458 Google Apps Script source files.');
}
for (const name of gsFiles) {
  const file = path.join(googleDir, name);
  const source = fs.readFileSync(file, 'utf8');
  new vm.Script(source, { filename: name });
  console.log(`PASS: Apps Script syntax ${name}`);
}
new vm.Script(gsFiles.map(name => fs.readFileSync(path.join(googleDir, name), 'utf8')).join('\n'), { filename: 'V1458_combined_GAS_source' });
console.log('PASS: all Apps Script files parse together without duplicate declarations');

const expected = JSON.parse(fs.readFileSync(path.join(root, 'tests/ui-sha256.json'), 'utf8'));
for (const [relative, expectedHash] of Object.entries(expected)) {
  if (relative === 'index.html') continue;
  const file = path.join(root, relative);
  if (!fs.existsSync(file)) throw new Error(`Missing UI asset: ${relative}`);
  const actualHash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  if (actualHash !== expectedHash) throw new Error(`UI asset changed unexpectedly: ${relative}`);
}
const originalIndex = zlib.gunzipSync(fs.readFileSync(path.join(root, 'tests/baselines/v1458_original_index.html.gz'))).toString('utf8');
const currentIndex = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const backendBlock = /<script data-src="BACKEND_CLIENT\.js">[\s\S]*?<\/script>/g;
const adminBlock = /<script id="balang-v1458-[^"]*-admin-ui">[\s\S]*?<\/script>/g;
const qrScannerOverride = /(?:\/\* V1458 QR scanner correction: retain the camera-capable scanner installed in the member QR workflow above\. \*\/|window\.scanActivityQR = function \(\) \{ window\.modal\('Quét QR điểm danh',[^\n]*\};)/g;
const qrResultBlock = /function qrScanResult\(code\) \{[\s\S]*?\n  \}/g;
const cameraQrScannerBlock = /window\.scanActivityQR = function \(\) \{[\s\S]*?(?=  window\.v1413ManualScan = function \()/g;
const youthAssistantBlock = /<script id="v1427-ai-assistant">[\s\S]*?<\/script>/g;
/* Chỉ cho phép thay đổi lớp nguồn ô bản đồ để bổ sung attribution bắt buộc và dùng endpoint OSMF hiện hành. */
const mapBaseLayerBlock = /map = L\.map\(el, \{ scrollWheelZoom: false, attributionControl: (?:false|true) \}\)\.setView\(CENTER, 15\);\s*layers\.street = L\.tileLayer\([\s\S]*?\);\s*layers\.sat = L\.tileLayer\([\s\S]*?\);/g;
/* Cho phép thay riêng trang sao lưu: bản GAS phải dùng bản sao lưu/khôi phục toàn hệ thống trên Drive, JSON chỉ còn cho chế độ demo. */
const backupPageBlock = /function backupPage\(\)\{[\s\S]*?(?=\nfunction backupJson\()/g;
function normalizeApprovedBackendChanges(html, label) {
  if ((html.match(backendBlock) || []).length !== 1 || (html.match(adminBlock) || []).length !== 1 || (html.match(qrScannerOverride) || []).length !== 1 || (html.match(qrResultBlock) || []).length !== 1 || (html.match(cameraQrScannerBlock) || []).length !== 1 || (html.match(youthAssistantBlock) || []).length !== 1 || (html.match(mapBaseLayerBlock) || []).length !== 1 || (html.match(backupPageBlock) || []).length !== 1) {
    throw new Error(`${label}: expected one backend bridge, one authentication admin bridge, one QR scanner restoration, one QR result handler, one camera scanner and one map base-layer block and one Drive backup-page block.`);
  }
  return html.replace(backendBlock, '<V1458_BACKEND_BRIDGE>').replace(adminBlock, '<V1458_AUTH_ADMIN_BRIDGE>')
    .replace(qrScannerOverride, '<V1458_QR_SCANNER_RESTORATION>')
    .replace(qrResultBlock, '<V1458_QR_RESULT_HANDLER>')
    .replace(cameraQrScannerBlock, '<V1458_CAMERA_QR_SCANNER>')
    .replace(youthAssistantBlock, '<V1458_YOUTH_ASSISTANT>')
    .replace(mapBaseLayerBlock, '<V1458_MAP_BASE_LAYERS>').replace(backupPageBlock, '<V1458_DRIVE_BACKUP_PAGE>')
    .replace('Tài khoản/xác minh hai bước', 'Tài khoản/Passkey');
}
if (crypto.createHash('sha256').update(originalIndex).digest('hex') !== expected['index.html']) {
  throw new Error('Stored original V1458 index baseline does not match the recorded SHA-256.');
}
if (normalizeApprovedBackendChanges(originalIndex, 'Original V1458') !== normalizeApprovedBackendChanges(currentIndex, 'Current V1458')) {
  throw new Error('V1458 index.html contains changes outside the approved backend/authentication bridge blocks.');
}
console.log(`PASS: ${Object.keys(expected).length - 1} static UI assets are byte-identical; page structure/layout matches original outside approved backend/authentication bridges, QR camera scanner/result handler, youth assistant integration, one map base-layer attribution patch, one Drive backup-page integration, and one auth label`);

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(root, full).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      if (['node_modules', '.git', '.clasp'].includes(entry.name)) continue;
      walk(full, out);
    } else out.push(rel);
  }
  return out;
}
const allFiles = walk(root);
const forbidden = allFiles.filter(rel =>
  rel === '.env' || /^\.env\./.test(rel) && rel !== '.env.example' ||
  rel === '.clasp.json' || rel.endsWith('/.clasp.json') ||
  /(^|\/)store\.json$/i.test(rel) ||
  /(^|\/)server\/data(\/|$)/i.test(rel) ||
  /(^|\/)node_modules(\/|$)/i.test(rel)
);
if (forbidden.length) throw new Error('Private runtime files must not enter source package: ' + forbidden.join(', '));
console.log('PASS: no .env, .clasp.json, store.json, server/data or node_modules in source package');
console.log('PASS: Apps Script source and V1458 UI integrity validation complete');
