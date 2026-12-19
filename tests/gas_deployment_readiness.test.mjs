import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(root, 'tools', 'verify-gas-deployment.mjs');
let state = 'ready';
const server = createServer((req, res) => {
  if (req.url?.startsWith('/macros/s/test/exec?action=deployReadiness')) {
    const checks = {
      bundleAvailable: true,
      cryptoSelfTest: true,
      dataKeyReady: state === 'ready',
      pepperReady: state === 'ready',
      storeSheetReady: state === 'ready'
    };
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, data: { service: 'CHI_DOAN_BA_LANG_V1458_GAS', ready: state === 'ready', checks } }));
    return;
  }
  res.writeHead(404); res.end('not found');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const localBase = `http://127.0.0.1:${port}`;
const preloader = path.join(root, 'tests', 'fixtures', 'health-fetch-preload.mjs');
await fs.mkdir(path.dirname(preloader), { recursive: true });
await fs.writeFile(preloader, `
const originalFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const raw = input instanceof URL ? input.href : String(input);
  if (raw.startsWith('https://script.google.com/macros/s/test/exec')) {
    const parsed = new URL(raw);
    return originalFetch(${JSON.stringify(localBase)} + parsed.pathname + parsed.search, init);
  }
  return originalFetch(input, init);
};
`, 'utf8');

const run = (args = []) => new Promise(resolve => {
  const child = spawn(process.execPath, ['--import', preloader, script, ...args], {
    cwd: root,
    env: { ...process.env, V1458_GAS_WEB_APP_URL: 'https://script.google.com/macros/s/test/exec' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => stdout += chunk);
  child.stderr.on('data', chunk => stderr += chunk);
  child.on('close', code => resolve({ code, stdout, stderr }));
});

try {
  const bundleOnly = await run(['--mode=bundle']);
  assert.equal(bundleOnly.code, 0, bundleOnly.stderr || bundleOnly.stdout);
  state = 'setup-required';
  const production = await run(['--mode=production']);
  assert.notEqual(production.code, 0, 'production mode must fail closed when Google setup is incomplete');
  assert.match(production.stderr, /dataKeyReady, pepperReady, storeSheetReady|ready=false/);
  state = 'ready';
  const full = await run(['--mode=production']);
  assert.equal(full.code, 0, full.stderr || full.stdout);
} finally {
  server.close();
  await fs.rm(preloader, { force: true });
  try { await fs.rmdir(path.dirname(preloader)); } catch {}
}
console.log('PASS: backend deployment probe accepts a compiled bundle before first-install provisioning');
console.log('PASS: Pages production probe refuses to publish before keys, pepper and V1458_STORE are ready');
console.log('PASS: Pages production probe accepts a fully provisioned V1458 Apps Script backend');
