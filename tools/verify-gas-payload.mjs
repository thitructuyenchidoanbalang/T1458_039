import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const sourceDir = path.resolve(process.argv[2] || 'google');
const payloadDir = path.resolve(process.argv[3] || 'gas-src');
function fail(message) { throw new Error(`GAS deployment payload verification failed: ${message}`); }
function digest(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }

if (!fs.existsSync(sourceDir) || !fs.existsSync(payloadDir)) fail('source or payload directory is missing');
const requiredBundle = path.join(sourceDir, 'V1458_NOBLE_BUNDLE.gs');
if (!fs.existsSync(requiredBundle)) fail('generated V1458_NOBLE_BUNDLE.gs is missing; run the pinned crypto build first');
const bundleText = fs.readFileSync(requiredBundle, 'utf8');
if (Buffer.byteLength(bundleText, 'utf8') < 5000 || !bundleText.includes('V1458NobleBundle')) {
  fail('generated bundle is unexpectedly small or does not expose V1458NobleBundle');
}

const sourceFiles = fs.readdirSync(sourceDir).filter(name => name.endsWith('.gs') || name === 'appsscript.json').sort();
if (!sourceFiles.includes('V1458_NOBLE_BUNDLE.gs')) fail('bundle is not in the source file set');
for (const name of sourceFiles) {
  const source = path.join(sourceDir, name);
  const deployed = path.join(payloadDir, name);
  if (!fs.existsSync(deployed)) fail(`${name} is missing from gas-src deployment payload`);
  if (digest(source) !== digest(deployed)) fail(`${name} differs between source and gas-src payload`);
}
const payloadFiles = fs.readdirSync(payloadDir).filter(name => name.endsWith('.gs') || name === 'appsscript.json').sort();
if (JSON.stringify(payloadFiles) !== JSON.stringify(sourceFiles)) {
  fail('Apps Script payload file set differs from the verified source file set');
}
const manifest = JSON.parse(fs.readFileSync(path.join(payloadDir, 'appsscript.json'), 'utf8'));
if (manifest.runtimeVersion !== 'V8') fail('Apps Script manifest must use V8 runtime');
if (manifest.webapp?.executeAs !== 'USER_DEPLOYING' || manifest.webapp?.access !== 'ANYONE_ANONYMOUS') {
  fail('Apps Script Web App access settings do not match the V1458 bridge contract');
}
console.log(`PASS: ${sourceFiles.length} Apps Script source files copied byte-for-byte to deployment payload`);
console.log(`PASS: Noble bundle ${digest(path.join(payloadDir, 'V1458_NOBLE_BUNDLE.gs'))}`);
console.log('PASS: V8 manifest and Web App bridge settings verified');
