import process from 'node:process';

const args = new Set(process.argv.slice(2));
const mode = args.has('--mode=production') ? 'production' : 'bundle';
const endpoint = String(process.env.V1458_GAS_WEB_APP_URL || '').trim();
if (!/^https:\/\/script\.google\.com\/macros\/s\/[^/?#]+\/exec$/.test(endpoint)) {
  throw new Error('V1458_GAS_WEB_APP_URL must be the exact HTTPS Apps Script /exec URL.');
}

const url = new URL(endpoint);
url.searchParams.set('action', 'deployReadiness');
const controller = new AbortController();
const timeout = setTimeout(() => controller.abort(), 20000);
let response;
try {
  response = await fetch(url, { method: 'GET', redirect: 'follow', signal: controller.signal, headers: { accept: 'application/json' } });
} catch (error) {
  throw new Error(`Apps Script health request failed: ${error?.name === 'AbortError' ? 'timeout after 20 seconds' : String(error?.message || error)}`);
} finally {
  clearTimeout(timeout);
}
if (!response.ok) throw new Error(`Apps Script health endpoint returned HTTP ${response.status}.`);
const contentType = String(response.headers.get('content-type') || '').toLowerCase();
if (!contentType.includes('application/json')) throw new Error(`Apps Script health endpoint did not return JSON (content-type: ${contentType || 'missing'}).`);
let body;
try { body = await response.json(); }
catch { throw new Error('Apps Script health endpoint returned invalid JSON.'); }
if (!body || body.ok !== true || !body.data || body.data.service !== 'CHI_DOAN_BA_LANG_V1458_GAS') {
  throw new Error('Apps Script health response does not identify the expected V1458 backend.');
}
const checks = body.data.checks || {};
const required = ['bundleAvailable', 'cryptoSelfTest'];
if (mode === 'production') required.push('dataKeyReady', 'pepperReady', 'storeSheetReady');
const failed = required.filter(name => checks[name] !== true);
if (failed.length) {
  throw new Error(`Apps Script ${mode} readiness failed: ${failed.join(', ')}. The Pages deployment is blocked.`);
}
if (mode === 'production' && body.data.ready !== true) {
  throw new Error('Apps Script reports ready=false. The Pages deployment is blocked.');
}
console.log(`PASS: V1458 Apps Script health endpoint (${mode})`);
console.log(`PASS: Noble bundle available and NIST self-test passed in Apps Script`);
if (mode === 'production') console.log('PASS: data key, pepper and V1458_STORE schema are ready');
