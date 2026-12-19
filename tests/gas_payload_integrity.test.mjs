import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const verifier = path.join(root, 'tools', 'verify-gas-payload.mjs');
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'v1458-gas-payload-'));
const source = path.join(temp, 'google'), payload = path.join(temp, 'gas-src');
await fs.mkdir(source); await fs.mkdir(payload);
const manifest = JSON.stringify({ runtimeVersion: 'V8', webapp: { executeAs: 'USER_DEPLOYING', access: 'ANYONE_ANONYMOUS' } });
const bundle = '// compiled fake test bundle\nvar V1458NobleBundle = { gcm: function () {} };\n' + 'x'.repeat(6000);
await fs.writeFile(path.join(source, 'V1458_NOBLE_BUNDLE.gs'), bundle);
await fs.writeFile(path.join(source, 'V1458_CRYPTO.gs'), 'var V1458Crypto = {};');
await fs.writeFile(path.join(source, 'appsscript.json'), manifest);
for (const name of await fs.readdir(source)) await fs.copyFile(path.join(source, name), path.join(payload, name));
try {
  let result = spawnSync(process.execPath, [verifier, source, payload], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /PASS: 3 Apps Script source files copied byte-for-byte/);
  await fs.writeFile(path.join(payload, 'V1458_NOBLE_BUNDLE.gs'), '// truncated');
  result = spawnSync(process.execPath, [verifier, source, payload], { encoding: 'utf8' });
  assert.notEqual(result.status, 0, 'payload verifier must reject a missing or altered bundle');
  assert.match(result.stderr, /differs between source and gas-src payload/);
} finally {
  await fs.rm(temp, { recursive: true, force: true });
}
console.log('PASS: deployment payload verifier requires bundle and enforces byte-for-byte source integrity');
