'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function buildHarness() {
  const properties = new Map();
  const cache = new Map();
  const requests = [];
  const responses = [];
  let lockHeld = false;
  const context = {
    console,
    JSON, Object, Array, String, Number, Math, RegExp, Error, Date,
    BCH: { 'Bí thư': true, 'Phó Bí thư': true, 'Ủy viên BCH': true },
    fail(code, message) { const error = new Error(message); error.code = code; throw error; },
    sha(value) { return crypto.createHash('sha256').update(String(value)).digest('hex'); },
    PropertiesService: { getScriptProperties() { return {
      getProperty(key) { return properties.has(key) ? properties.get(key) : null; },
      setProperty(key, value) { properties.set(key, String(value)); return this; },
      deleteProperty(key) { properties.delete(key); return this; }
    }; } },
    CacheService: { getScriptCache() { return {
      get(key) { return cache.has(key) ? cache.get(key) : null; },
      put(key, value, ttl) { cache.set(key, String(value)); }
    }; } },
    LockService: { getScriptLock() { return {
      tryLock() { if (lockHeld) return false; lockHeld = true; return true; },
      releaseLock() { lockHeld = false; }
    }; } },
    UrlFetchApp: { fetch(url, options) {
      requests.push({ url, options, body: JSON.parse(options.payload) });
      if (!responses.length) throw new Error('No mocked provider response configured');
      return responses.shift();
    } }
  };
  vm.createContext(context);
  const file = path.join(__dirname, '..', 'google', 'V1458_ASSISTANT.gs');
  vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: 'V1458_ASSISTANT.gs' });
  return {
    context, properties, cache, requests, responses,
    enqueue(status, value) {
      responses.push({ getResponseCode() { return status; }, getContentText() { return JSON.stringify(value); } });
    }
  };
}

(function run() {
  const h = buildHarness();
  const { context, properties, requests, responses } = h;
  const secret = 'AQ.' + 'Abcdefghijklmnopqrstuvwxyz0123456789';

  assert.deepEqual(JSON.parse(JSON.stringify(context.apiAssistantConfigStatus({}, { role: 'Đoàn viên' }))), { configured: false, canConfigure: false });
  assert.throws(() => context.apiAssistantConfigSet({ apiKey: secret }, { role: 'Đoàn viên' }), e => e.code === 'FORBIDDEN');
  assert.deepEqual(JSON.parse(JSON.stringify(context.apiAssistantConfigSet({ apiKey: secret }, { role: 'Bí thư' }))), { configured: true });
  assert.equal(properties.get('V1458_GEMINI_API_KEY'), secret);
  assert.deepEqual(JSON.parse(JSON.stringify(context.apiAssistantConfigStatus({}, { role: 'Bí thư' }))), { configured: true, canConfigure: true });
  assert.throws(() => context.apiAssistantConfigSet({ apiKey: 'not a valid key' }, { role: 'Bí thư' }), e => e.code === 'BAD_INPUT');

  const grounded = {
    status: 'completed',
    steps: [
      { type: 'google_search_call', arguments: { queries: ['quy định công tác Đoàn'] } },
      { type: 'google_search_result', result: [{ search_suggestions: '<div class=\"search-widget\">Google Search</div>' }] },
      { type: 'model_output', content: [{ type: 'text', text: 'Câu trả lời có căn cứ.', annotations: [{ type: 'url_citation', url: 'https://example.org/source', title: 'Nguồn chính thức' }] }] }
    ]
  };
  h.enqueue(200, grounded);
  const accountContext = { account: { id: 'ACCOUNT-01', name: 'DO-NOT-SEND-THIS-NAME' }, role: 'Bí thư' };
  const result = context.v1458AssistantGenerate_({ question: 'Quy định công tác Đoàn là gì?' }, accountContext);
  assert.equal(result.text, 'Câu trả lời có căn cứ.');
  assert.equal(result.sources[0].uri, 'https://example.org/source');
  assert.equal(result.searchEntryHtml, '<div class="search-widget">Google Search</div>');
  assert.equal(result.searchUnavailable, false);
  const req = requests[0];
  assert.match(req.url, /v1beta\/interactions$/);
  assert.equal(req.options.headers['x-goog-api-key'], secret);
  assert.deepEqual(req.body.tools, [{ type: 'google_search' }]);
  assert.equal(req.body.model, 'gemini-3.8-flash');
  assert.equal(req.body.generation_config.thinking_level, 'low');
  assert.equal(req.body.store, false);
  assert.equal(req.body.input, 'Quy định công tác Đoàn là gì?');
  assert.doesNotMatch(JSON.stringify(req.body), /DO-NOT-SEND-THIS-NAME|ACCOUNT-01|memberId|attendance|notifications/);
  assert.equal(JSON.stringify(req.body).includes(secret), false);

  // Each account is limited to eight requests in a 60-second cache window.
  for (let i = 0; i < 7; i++) {
    h.enqueue(200, { status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: 'OK' }] }] });
    context.v1458AssistantGenerate_({ question: 'Câu hỏi kiểm tra ' + i }, accountContext);
  }
  assert.throws(() => context.v1458AssistantGenerate_({ question: 'Lượt thứ chín' }, accountContext), e => e.code === 'RATE_LIMIT');
  assert.equal(requests.length, 8);

  // A tier that cannot use Search still gets an ordinary Gemini answer, clearly marked ungrounded.
  const fallback = buildHarness();
  fallback.properties.set('V1458_GEMINI_API_KEY', secret);
  fallback.enqueue(403, { error: { message: 'Google Search grounding is not available on this tier; paid tier required.' } });
  fallback.enqueue(200, { status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: 'Câu trả lời AI không có tra cứu web.' }] }] });
  const fallbackResult = fallback.context.v1458AssistantGenerate_({ question: 'Hãy giải thích công tác Đoàn.' }, { account: { id: 'ACCOUNT-02' } });
  assert.equal(fallbackResult.searchUnavailable, true);
  assert.equal(fallbackResult.text, 'Câu trả lời AI không có tra cứu web.');
  assert.equal(fallback.requests.length, 2);
  assert.equal(Object.hasOwn(fallback.requests[0].body, 'tools'), true);
  assert.deepEqual(fallback.requests[0].body.tools, [{ type: 'google_search' }]);
  assert.equal(Object.hasOwn(fallback.requests[1].body, 'tools'), false);
  assert.equal(fallback.requests[1].body.store, false);

  // Google Search on Free Tier can surface as a generic 429 quota response.
  const freeTier429 = buildHarness();
  freeTier429.properties.set('V1458_GEMINI_API_KEY', secret);
  freeTier429.enqueue(429, { error: { message: 'You exceeded your current quota.' } });
  freeTier429.enqueue(200, { status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: 'Câu trả lời không dùng Search.' }] }] });
  const freeTier429Result = freeTier429.context.v1458AssistantGenerate_({ question: 'Hướng dẫn sinh hoạt Chi đoàn.' }, { account: { id: 'ACCOUNT-03' } });
  assert.equal(freeTier429Result.searchUnavailable, true);
  assert.equal(freeTier429Result.text, 'Câu trả lời không dùng Search.');
  assert.equal(freeTier429.requests.length, 2);
  assert.equal(Object.hasOwn(freeTier429.requests[1].body, 'tools'), false);

  // Empty API key disables remote AI; invalid credentials and provider quota return distinct errors.
  const disabled = buildHarness();
  assert.equal(disabled.context.v1458AssistantGenerate_({ question: 'Xin chào' }, { account: { id: 'A' } }).configured, false);
  const invalid = buildHarness();
  invalid.properties.set('V1458_GEMINI_API_KEY', secret);
  invalid.enqueue(401, { error: { message: 'Invalid API key' } });
  assert.throws(() => invalid.context.v1458AssistantGenerate_({ question: 'Xin chào' }, { account: { id: 'B' } }), e => e.code === 'ASSISTANT_KEY_INVALID');
  assert.throws(() => context.v1458AssistantGenerate_({ question: 'x'.repeat(1501) }, { account: { id: 'ACCOUNT-99' } }), e => e.code === 'BAD_INPUT');

  console.log('PASS: Gemini API key format AQ.* and server-side Script Properties configuration');
  console.log('PASS: only BCH can configure AI; API key is never returned');
  console.log('PASS: Gemini 3.8 Flash Interactions API uses Google Search, LOW thinking and store:false');
  console.log('PASS: only the submitted question is sent externally; account identity is excluded');
  console.log('PASS: Google Search 403/429 tier denial retries without grounding and marks the answer clearly');
  console.log('PASS: per-account rate limit is enforced at eight requests per minute');
  console.log('PASS: invalid key, disabled service and oversized prompts are handled safely');
})();
