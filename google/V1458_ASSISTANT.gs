/**
 * V1458 – Trợ lý Ba Lăng / Trợ lý thanh niên.
 * Gemini is called from Apps Script; API keys are kept in Script Properties,
 * never returned to GitHub Pages or stored in browser localStorage.
 */
var V1458_ASSISTANT_KEY_PROPERTY = 'V1458_GEMINI_API_KEY';
var V1458_ASSISTANT_MODEL = 'gemini-3.8-flash';
var V1458_ASSISTANT_MAX_QUESTION = 1500;
var V1458_ASSISTANT_RATE_LIMIT = 8;
var V1458_ASSISTANT_RATE_WINDOW_SECONDS = 60;

function apiAssistantConfigStatus(_request, ctx) {
  return {
    configured: !!PropertiesService.getScriptProperties().getProperty(V1458_ASSISTANT_KEY_PROPERTY),
    canConfigure: !!(ctx && BCH[ctx.role])
  };
}

function apiAssistantConfigSet(request, ctx) {
  if (!ctx || !BCH[ctx.role]) fail('FORBIDDEN', 'Chỉ Ban Chấp hành được cấu hình Trợ lý AI.');
  var key = String(request.apiKey == null ? '' : request.apiKey).trim();
  var props = PropertiesService.getScriptProperties();
  if (!key) {
    props.deleteProperty(V1458_ASSISTANT_KEY_PROPERTY);
    return { configured: false };
  }
  if (key.length < 20 || key.length > 200 || /\s/.test(key) || !/^[A-Za-z0-9._-]+$/.test(key)) {
    fail('BAD_INPUT', 'Gemini API Key không đúng định dạng. Hãy kiểm tra khóa rồi nhập lại.');
  }
  props.setProperty(V1458_ASSISTANT_KEY_PROPERTY, key);
  return { configured: true };
}

function v1458AssistantRateLimit_(accountId) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(3000)) fail('RATE_LIMIT', 'Trợ lý đang bận. Vui lòng thử lại sau ít giây.');
  try {
    var cache = CacheService.getScriptCache();
    var cacheKey = 'V1458_AI_RATE_' + sha(String(accountId || 'unknown')).slice(0, 32);
    var current = Number(cache.get(cacheKey) || 0);
    if (current >= V1458_ASSISTANT_RATE_LIMIT) {
      fail('RATE_LIMIT', 'Trợ lý AI đang được sử dụng nhiều. Vui lòng thử lại sau khoảng một phút.');
    }
    cache.put(cacheKey, String(current + 1), V1458_ASSISTANT_RATE_WINDOW_SECONDS);
  } finally {
    lock.releaseLock();
  }
}

/**
 * Runs outside the spreadsheet transaction (the HTTP entry authenticates first).
 * Only the submitted question is sent to Gemini. No account name, member profile,
 * attendance, tasks, notifications or previous chat turns are included. Interactions
 * are stateless at Google with store:false.
 */
function v1458AssistantGenerate_(request, ctx) {
  if (!ctx || !ctx.account || !ctx.account.id) fail('AUTH', 'Phiên đăng nhập không hợp lệ.');
  var question = String(request.question == null ? '' : request.question).trim();
  if (!question || question.length > V1458_ASSISTANT_MAX_QUESTION) {
    fail('BAD_INPUT', 'Câu hỏi phải có nội dung và không vượt quá 1.500 ký tự.');
  }
  var key = PropertiesService.getScriptProperties().getProperty(V1458_ASSISTANT_KEY_PROPERTY);
  if (!key) return { configured: false, text: '', sources: [], searchQueries: [], searchEntryHtml: '', searchUnavailable: false };
  v1458AssistantRateLimit_(ctx.account.id);

  var endpoint = 'https://generativelanguage.googleapis.com/v1beta/interactions';
  var systemText = 'Bạn là Trợ lý Ba Lăng, hỗ trợ công tác Đoàn, Hội, Đội và hoạt động thanh niên. Trả lời bằng tiếng Việt, rõ ràng, ngắn gọn, có thể áp dụng. Không tự nhận là cơ quan có thẩm quyền; không bịa điều lệ, văn bản, số liệu hay ngày hiệu lực. Với quy định pháp luật/nghiệp vụ có thể thay đổi, hãy nêu cần đối chiếu văn bản chính thức và dẫn nguồn khi có. Không yêu cầu hoặc khuyến khích người dùng gửi mật khẩu, mã OTP, số CCCD hoặc dữ liệu cá nhân nhạy cảm.';
  var basePayload = {
    model: V1458_ASSISTANT_MODEL,
    input: question,
    system_instruction: systemText,
    generation_config: { thinking_level: 'low' },
    store: false
  };
  var searchPayload = JSON.parse(JSON.stringify(basePayload));
  searchPayload.tools = [{ type: 'google_search' }];

  function callProvider_(requestPayload) {
    return UrlFetchApp.fetch(endpoint, {
      method: 'post',
      contentType: 'application/json',
      headers: { 'x-goog-api-key': key },
      payload: JSON.stringify(requestPayload),
      muteHttpExceptions: true
    });
  }
  function parseResponse_(response) {
    var bodyText = response.getContentText() || '{}', body = {};
    try { body = JSON.parse(bodyText); } catch (_parseError) {}
    return { status: response.getResponseCode(), body: body };
  }

  var received;
  try {
    received = parseResponse_(callProvider_(searchPayload));
  } catch (err) {
    console.error('V1458 assistant provider request failed: ' + String(err && err.message || err));
    fail('ASSISTANT_UNAVAILABLE', 'Hiện chưa kết nối được dịch vụ AI. Trợ lý vẫn có thể tra cứu dữ liệu nội bộ.');
  }
  var status = received.status, body = received.body, searchUnavailable = false;

  /* Search grounding is not enabled on every Gemini API tier/project. Retry once
     without Search only when Google explicitly reports a grounding entitlement/input issue. */
  var providerMessage = String(body && body.error && body.error.message || '');
  if ((status === 400 || status === 403 || status === 429) && (status === 429 || /(google\s*search|grounding|paid\s*tier|billing|not available.*search|search.*not available)/i.test(providerMessage))) {
    searchUnavailable = true;
    try {
      received = parseResponse_(callProvider_(basePayload));
      status = received.status;
      body = received.body;
    } catch (fallbackErr) {
      console.error('V1458 assistant no-search fallback failed: ' + String(fallbackErr && fallbackErr.message || fallbackErr));
      fail('ASSISTANT_UNAVAILABLE', 'Dịch vụ AI chưa phản hồi. Vui lòng thử lại sau.');
    }
  }

  if (status < 200 || status >= 300) {
    console.error('V1458 assistant provider returned HTTP ' + status);
    if (status === 401 || status === 403) fail('ASSISTANT_KEY_INVALID', 'Khóa Gemini không hợp lệ, dự án chưa được cấp quyền hoặc chưa bật dịch vụ AI. Hãy nhờ Ban Chấp hành kiểm tra cấu hình.');
    if (status === 429) fail('ASSISTANT_QUOTA', 'Dịch vụ AI đang giới hạn lượt sử dụng. Vui lòng thử lại sau.');
    if (status === 503 || status === 504) fail('ASSISTANT_UNAVAILABLE', 'Dịch vụ AI đang quá tải. Vui lòng thử lại sau.');
    fail('ASSISTANT_PROVIDER', 'Dịch vụ AI tạm thời không trả lời được. Vui lòng thử lại sau.');
  }
  if (body && body.status && body.status !== 'completed') {
    fail('ASSISTANT_PROVIDER', 'Gemini chưa hoàn tất câu trả lời. Vui lòng thử lại sau.');
  }

  var steps = Array.isArray(body && body.steps) ? body.steps : [];
  var answerParts = [], sources = [], queries = [], searchEntryHtml = '';
  function addSource_(title, uri) {
    uri = String(uri || '');
    if (!/^https:\/\//i.test(uri)) return;
    if (sources.some(function (x) { return x.uri === uri; })) return;
    sources.push({ title: String(title || uri).slice(0, 180), uri: uri });
  }
  steps.forEach(function (step) {
    if (!step || typeof step !== 'object') return;
    if (step.type === 'google_search_call') {
      var args = step.arguments || {};
      (Array.isArray(args.queries) ? args.queries : []).forEach(function (q) {
        if (typeof q === 'string' && q.trim() && queries.indexOf(q.trim()) < 0 && queries.length < 4) queries.push(q.trim());
      });
    }
    if (step.type === 'google_search_result') {
      var results = Array.isArray(step.result) ? step.result : [];
      results.forEach(function (r) {
        if (!searchEntryHtml && r && typeof r.search_suggestions === 'string') searchEntryHtml = r.search_suggestions;
      });
      if (!searchEntryHtml && Array.isArray(step.content)) step.content.forEach(function (part) {
        if (!searchEntryHtml && part && typeof part.search_suggestions === 'string') searchEntryHtml = part.search_suggestions;
      });
    }
    if (step.type === 'model_output' && Array.isArray(step.content)) {
      step.content.forEach(function (part) {
        if (!part) return;
        if (part.type === 'text' && typeof part.text === 'string') answerParts.push(part.text);
        (Array.isArray(part.annotations) ? part.annotations : []).forEach(function (annotation) {
          if (annotation && (annotation.type === 'url_citation' || annotation.url || annotation.uri)) {
            addSource_(annotation.title, annotation.url || annotation.uri);
          }
        });
      });
    }
  });
  var answer = answerParts.join('\n').trim();
  if (!answer && typeof body.output_text === 'string') answer = body.output_text.trim();
  if (!answer) fail('ASSISTANT_EMPTY', 'AI chưa tạo được câu trả lời. Hãy thử diễn đạt câu hỏi khác.');
  return {
    configured: true,
    text: answer.slice(0, 12000),
    sources: sources.slice(0, 4),
    searchQueries: queries,
    searchEntryHtml: String(searchEntryHtml || '').slice(0, 20000),
    searchUnavailable: searchUnavailable
  };
}
