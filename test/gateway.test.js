import test from 'node:test';
import assert from 'node:assert/strict';
import { createGateway, MAX_SSE_EVENT_BYTES, MAX_SSE_LINE_BYTES } from '../server/gateway.js';

const models = JSON.stringify([
  { id: 'draft', label: 'Draft', provider: 'test', inputUsdPerMillion: 1, outputUsdPerMillion: 2 },
  { id: 'review', label: 'Review', provider: 'test', inputUsdPerMillion: 3, outputUsdPerMillion: 4 },
  { id: 'route', label: 'Draft then review', provider: 'test', steps: ['draft', 'review'] },
]);

function streamResponse(chunks, status = 200, contentType = 'text/event-stream') {
  const body = ReadableStream.from(chunks.map((chunk) => new TextEncoder().encode(chunk)));
  return { ok: status >= 200 && status < 300, status, body, headers: { get(name) { return name === 'content-type' ? contentType : null; } }, async json() { return JSON.parse(chunks.join('')); } };
}

function env(overrides = {}) {
  return { SPECMARK_GATEWAY_URL: 'https://gateway.example/v1', SPECMARK_GATEWAY_KEY: 'server-key', SPECMARK_MODELS: models, ...overrides };
}

test('streams output, records usage, TTFT, tariff cost and safe request shape', async () => {
  let request;
  const events = [];
  const gateway = createGateway(env(), async (url, options) => {
    request = { url: String(url), options, body: JSON.parse(options.body) };
    return streamResponse([
      'data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":" world"}}],"usage":{"prompt_tokens":10,"completion_tokens":5}}\n\n',
      'data: [DONE]\n\n',
    ]);
  });
  const result = await gateway.run({ modelId: 'draft', prompt: 'Say hello', settings: { temperature: 0.2, maxTokens: 20, effort: 'low', json: true }, onEvent: async (event) => events.push(event) });
  assert.equal(result.output, 'Hello world');
  assert.deepEqual(result.metrics.inputTokens, 10);
  assert.deepEqual(result.metrics.outputTokens, 5);
  assert.equal(result.metrics.costUsd, 0.00002);
  assert.equal(result.metrics.models[0].id, 'draft');
  assert.ok(result.metrics.ttftMs >= 0);
  assert.equal(request.url, 'https://gateway.example/v1/chat/completions');
  assert.equal(request.options.headers.authorization, 'Bearer server-key');
  assert.equal(request.body.response_format.type, 'json_object');
  assert.equal(request.body.reasoning_effort, 'low');
  assert.equal(events.filter((event) => event.type === 'output.delta').length, 2);
  assert.equal(events.some((event) => event.type === 'usage.recorded'), true);
});

test('runs a route and reports both models with cumulative metrics', async () => {
  const calls = [];
  const gateway = createGateway(env(), async (_url, options) => {
    calls.push(JSON.parse(options.body));
    const model = calls.at(-1).model;
    return streamResponse([
      `data: {"choices":[{"delta":{"content":"${model}"}}],"usage":{"prompt_tokens":2,"completion_tokens":3}}\n\n`,
      'data: [DONE]\n\n',
    ]);
  });
  const result = await gateway.run({ modelId: 'route', prompt: 'Review this', settings: {} });
  assert.equal(result.output, 'review');
  assert.deepEqual(calls.map((call) => call.model), ['draft', 'review']);
  assert.equal(result.metrics.inputTokens, 4);
  assert.equal(result.metrics.outputTokens, 6);
  assert.deepEqual(result.metrics.models.map((model) => model.id), ['draft', 'review']);
  assert.match(calls[1].messages[0].content, /Draft response:\ndraft/);
});

test('redacts assembled buffered prompts while preserving JSON and harmless text', async () => {
  let request;
  const gateway = createGateway(env(), async (_url, options) => {
    request = JSON.parse(options.body);
    return { ok: true, status: 200, async json() {
      return { choices: [{ message: { content: 'safe' } }], usage: { prompt_tokens: 1, output_tokens: 1 } };
    } };
  });
  const prompt = JSON.stringify({
    authorization: 'Bearer synthetic-buffer-token',
    cookie: 'sid=synthetic-cookie',
    note: 'Bearer',
  });
  const result = await gateway.run({ modelId: 'draft', prompt, settings: { stream: false } });
  const forwarded = request.messages[0].content;
  assert.deepEqual(JSON.parse(forwarded), {
    authorization: '[REDACTED]', cookie: '[REDACTED]', note: 'Bearer',
  });
  assert.equal(result.output, 'safe');
});

test('redacts streamed route drafts before forwarding them to the next model', async () => {
  const calls = [];
  const gateway = createGateway(env(), async (_url, options) => {
    const body = JSON.parse(options.body);
    calls.push(body);
    const output = calls.length === 1
      ? 'Draft authorization: Bearer synthetic-stream-token\ncookie: sid=synthetic-cookie'
      : 'reviewed';
    return streamResponse([
      `data: {"choices":[{"delta":{"content":${JSON.stringify(output)}}}],"usage":{"prompt_tokens":1,"completion_tokens":1}}\n\n`,
      'data: [DONE]\n\n',
    ]);
  });
  const result = await gateway.run({ modelId: 'route', prompt: 'Keep this task', runId: '550e8400-e29b-41d4-a716-446655440000' });
  assert.equal(result.output, 'reviewed');
  assert.match(calls[1].messages[0].content, /Keep this task/);
  assert.match(calls[1].messages[0].content, /Draft authorization: \[REDACTED\]/);
  assert.match(calls[1].messages[0].content, /cookie: \[REDACTED\]/);
  assert.doesNotMatch(calls[1].messages[0].content, /synthetic-(?:stream-token|cookie)/);
  assert.equal(calls[0].messages[0].content, 'Keep this task');
});

for (const stream of [false, true]) {
  test('removes complete protected JSON values from a ' + (stream ? 'split' : 'buffered') + ' routed draft', async () => {
    const calls = [];
    const draft = JSON.stringify({
      before: 'a useful result',
      'X-Session-Id': 'synthetic-session',
      'X-axis': 'elapsed',
      credentials: [{ data: 'synthetic-array-value', nested: ['a ] bracket', 'a "quote"'] }],
      details: {
        api_key: { nested: ['synthetic-object-value', { data: 'a } brace' }] },
        cookies: ['synthetic-cookie-value'], password: 1234, token: false, other: null,
      },
      after: '14:20 UTC',
    }, null, 2).replace('"credentials"', '"cred\\u0065ntials"')
      .replace('"X-Session-Id": ', '"X-Session-Id"\n  :\n  ');
    const gateway = createGateway(env(), async (_url, options) => {
      const request = JSON.parse(options.body);
      calls.push(request);
      const content = request.model === 'draft' ? 'X-axis: elapsed seconds\n' + draft : 'reviewed';
      if (!stream) return { ok: true, status: 200, async json() {
        return { choices: [{ message: { content } }], usage: { prompt_tokens: 1, completion_tokens: 1 } };
      } };
      return streamResponse([
        ...content.match(/[\s\S]{1,7}/g).map(part =>
          'data: ' + JSON.stringify({ choices: [{ delta: { content: part } }] }) + '\n\n'),
        'data: [DONE]\n\n',
      ]);
    });
    const result = await gateway.run({ modelId: 'route', prompt: 'Keep this task', settings: { stream } });
    assert.equal(result.output, 'reviewed');
    const prompt = calls[1].messages[0].content;
    assert.doesNotMatch(prompt, /synthetic-|1234|a \] bracket|a \} brace/);
    const prefix = 'Keep this task\n\nDraft response:\nX-axis: elapsed seconds\n';
    assert.ok(prompt.startsWith(prefix));
    const forwarded = prompt.slice(prefix.length).split('\n\nReview the draft')[0];
    assert.deepEqual(JSON.parse(forwarded), {
      before: 'a useful result', 'X-Session-Id': '[REDACTED]', 'X-axis': 'elapsed', credentials: '[REDACTED]',
      details: {
        api_key: '[REDACTED]', cookies: '[REDACTED]', password: '[REDACTED]', token: '[REDACTED]', other: null,
      },
      after: '14:20 UTC',
    });
    assert.ok(forwarded.includes('  "before": "a useful result",\n'));
  });
}

test('forwards only a server-shaped run UUID as x-session-id', async () => {
  const headers = [];
  const gateway = createGateway(env(), async (_url, options) => {
    headers.push(options.headers);
    return streamResponse(['data: {"choices":[{"delta":{"content":"ok"}}]}\n\n', 'data: [DONE]\n\n']);
  });
  await gateway.run({ modelId: 'draft', runId: '550e8400-e29b-41d4-a716-446655440000' });
  await gateway.run({ modelId: 'draft', runId: 'user-controlled-id' });
  assert.equal(headers[0]['x-session-id'], '550e8400-e29b-41d4-a716-446655440000');
  assert.equal(headers[1]['x-session-id'], undefined);
});

test('supports non-stream JSON responses and emits reasoning as reasoning.summary', async () => {
  const events = [];
  const gateway = createGateway(env(), async () => ({
    ok: true,
    status: 200,
    async json() { return { choices: [{ message: { content: '{"ok":true}', reasoning: 'step by step' } }], usage: { input_tokens: 2, output_tokens: 4, cost_usd: 0.7 } }; },
  }));
  const result = await gateway.run({ modelId: 'draft', prompt: 'JSON', settings: { stream: false, responseFormat: { type: 'json_object' } }, onEvent: (event) => events.push(event) });
  assert.equal(result.output, '{"ok":true}');
  assert.equal(result.metrics.costUsd, 0.7);
  assert.deepEqual(events.filter((event) => event.type === 'reasoning.summary').map((event) => event.text), ['step by step']);
});

test('uses JSON fallback from Content-Type, emits safe tool metadata and keeps unknown cost null', async () => {
  const events = [];
  const gateway = createGateway(env(), async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'application/json; charset=utf-8' },
    async json() { return { choices: [{ message: { content: 'answer', tool_calls: [{ id: 'call-1', function: { name: 'lookup', arguments: '{"secret":true}' } }] } }], usage: { prompt_tokens: 3 } }; },
  }));
  const result = await gateway.run({ modelId: 'draft', prompt: 'x', onEvent: (event) => events.push(event) });
  assert.equal(result.output, 'answer');
  assert.equal(result.metrics.inputTokens, 3);
  assert.equal(result.metrics.outputTokens, null);
  assert.equal(result.metrics.costUsd, null);
  assert.deepEqual(events.find((event) => event.type === 'tool.called'), { type: 'tool.called', tool: 'lookup', toolCallId: 'call-1', modelId: 'draft' });
});

test('rejects redirects, incomplete streams, empty answers and exposes redacted partial usage', async () => {
  const redirected = createGateway(env(), async () => ({ ok: true, redirected: true, status: 200, headers: { get: () => 'text/event-stream' }, body: ReadableStream.from([]) }));
  await assert.rejects(redirected.run({ modelId: 'draft', prompt: 'x' }), { code: 'UNEXPECTED_REDIRECT' });

  const incomplete = createGateway(env(), async () => streamResponse(['data: {"choices":[{"delta":{"content":"part"}}]}\n\n']));
  await assert.rejects(incomplete.run({ modelId: 'draft', prompt: 'x' }), { code: 'INCOMPLETE_STREAM' });

  const empty = createGateway(env(), async () => streamResponse(['data: {"choices":[{"delta":{}}]}\n\n', 'data: [DONE]\n\n']));
  await assert.rejects(empty.run({ modelId: 'draft', prompt: 'x' }), { code: 'EMPTY_RESPONSE' });

  const partial = createGateway(env(), async () => streamResponse([
    'data: {"choices":[{"delta":{"content":"part"}}],"usage":{"prompt_tokens":8}}\n\n',
    'data: {"error":{"message":"provider detail"}}\n\n',
  ]));
  await assert.rejects(partial.run({ modelId: 'draft', prompt: 'x' }), (error) => {
    assert.equal(error.code, 'UPSTREAM_ERROR');
    assert.equal(error.metrics.inputTokens, 8);
    assert.equal(error.metrics.outputTokens, null);
    assert.equal(error.metrics.costUsd, null);
    return true;
  });
});

test('fails safely for unknown models, insecure configuration and upstream errors', async () => {
  const gateway = createGateway(env(), async () => ({ ok: false, status: 401 }));
  await assert.rejects(gateway.run({ modelId: 'missing', prompt: 'x' }), { code: 'UNKNOWN_MODEL', message: 'Unknown model' });
  await assert.rejects(createGateway(env({ SPECMARK_GATEWAY_URL: 'http://gateway.example/v1' }), async () => ({})).run({ modelId: 'draft', prompt: 'x' }), { code: 'NOT_CONFIGURED' });
  await assert.rejects(gateway.run({ modelId: 'draft', prompt: 'x' }), { code: 'UPSTREAM_ERROR', message: 'Gateway request failed (401)' });
});

test('propagates cancellation and attaches partial route metrics on failure', async () => {
  const controller = new AbortController();
  let calls = 0;
  const gateway = createGateway(env(), async (_url, options) => {
    calls += 1;
    if (calls === 1) return streamResponse(['data: {"choices":[{"delta":{"content":"draft"}}]}\n\n', 'data: [DONE]\n\n']);
    controller.abort();
    const error = new Error('aborted');
    error.name = 'AbortError';
    throw error;
  });
  await assert.rejects(gateway.run({ modelId: 'route', prompt: 'x', signal: controller.signal }), (error) => {
    assert.equal(error.code, 'CANCELLED');
    assert.equal(error.metrics.models.length, 1);
    return true;
  });
});

test('cancels when the stream aborts after a partial answer', async () => {
  const controller = new AbortController();
  const body = {
    async *[Symbol.asyncIterator]() {
      yield new TextEncoder().encode('data: {"choices":[{"delta":{"content":"part"}}]}\n\n');
      controller.abort();
      const error = new Error('aborted');
      error.name = 'AbortError';
      throw error;
    },
  };
  const gateway = createGateway(env(), async () => ({ ok: true, status: 200, headers: { get: () => 'text/event-stream' }, body }));
  await assert.rejects(gateway.run({ modelId: 'draft', prompt: 'x', signal: controller.signal }), (error) => {
    assert.equal(error.code, 'CANCELLED');
    assert.equal(error.metrics.outputTokens, null);
    return true;
  });
});

test('keeps earlier and attributable partial spend when a route step fails', async () => {
  let requests = 0;
  const gateway = createGateway(env(), async () => {
    requests += 1;
    if (requests === 1) return Response.json({
      choices: [{ message: { content: 'Draft' } }], usage: { prompt_tokens: 6, completion_tokens: 2, cost_usd: 0.01 },
    });
    return streamResponse([
      'data: {"model":"review-effective","usage":{"prompt_tokens":4,"prompt_tokens_details":{"cached_tokens":2}}}\n\n',
      'data: {"error":{"message":"private error"}}\n\n',
    ]);
  });
  await assert.rejects(gateway.run({ modelId: 'route' }), error => {
    assert.equal(error.metrics.costUsd, null);
    assert.equal(error.metrics.knownCostUsd, 0.010006);
    assert.equal(error.metrics.costBasis, 'mixed');
    assert.equal(error.metrics.partialUsage, true);
    assert.equal(error.metrics.models[0].costUsd, 0.01);
    assert.equal(error.metrics.failedStep.responseModel, 'review-effective');
    assert.equal(error.metrics.failedStep.costUsd, null);
    assert.equal(error.metrics.failedStep.knownCostUsd, 0.000006);
    assert.equal(error.metrics.failedStep.uncachedInputTokens, 2);
    assert.equal(error.metrics.failedStep.cacheReadTokens, 2);
    assert.doesNotMatch(JSON.stringify(error), /private error/);
    return true;
  });
});

test('exposes a sanitised rate limit with cooldown and makes one request', async () => {
  let requests = 0;
  const gateway = createGateway(env(), async () => {
    requests += 1;
    return Response.json({ private: 'hidden response body' }, { status: 429, headers: {
      'retry-after': '7', 'x-request-id': 'private-request-id',
    } });
  });
  await assert.rejects(gateway.run({ modelId: 'draft' }), error => {
    assert.equal(error.status, 429);
    assert.equal(error.failureKind, 'rate_limited');
    assert.equal(error.retryable, true);
    assert.equal(error.retryAfterMs, 7000);
    assert.doesNotMatch(JSON.stringify(error), /hidden response body|private-request-id/);
    return true;
  });
  assert.equal(requests, 1);
});

test('times out a stalled stream using the shorter model timeout and preserves usage', async () => {
  const config = JSON.parse(models);
  config[0].timeoutMs = 15;
  let requestSignal;
  const gateway = createGateway(env({ SPECMARK_MODELS: JSON.stringify(config) }), async (_url, options) => {
    requestSignal = options.signal;
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"usage":{"prompt_tokens":10}}\n\n'));
        requestSignal.addEventListener('abort', () => controller.error(requestSignal.reason), { once: true });
      },
    });
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  });
  // The native timeout signal does not retain the event loop.
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    await assert.rejects(gateway.run({ modelId: 'draft', settings: { timeoutMs: 100, deadlineMs: 1000 } }), error => {
      assert.equal(error.code, 'TIMEOUT');
      assert.equal(error.failureKind, 'timeout');
      assert.equal(error.timeoutScope, 'step');
      assert.equal(error.metrics.failedStep.effectiveSettings.timeoutMs, 15);
      assert.equal(error.metrics.knownCostUsd, 0.00001);
      return true;
    });
    assert.equal(requestSignal.aborted, true);
  } finally {
    clearTimeout(keepAlive);
  }
});

test('shares the route deadline and stops spending at the configured cost threshold', async () => {
  let requests = 0;
  const gateway = createGateway(env(), async () => {
    requests += 1;
    return Response.json({
      choices: [{ message: { content: 'Answer' } }],
      usage: { prompt_tokens: 1, completion_tokens: 1, cost_usd: 0.02 },
    });
  });
  await assert.rejects(gateway.run({ modelId: 'route', settings: { deadlineMs: 0 } }), {
    code: 'TIMEOUT', timeoutScope: 'route',
  });
  assert.equal(requests, 0);
  await assert.rejects(gateway.run({ modelId: 'route', settings: { maxCostUsd: 0.02 } }), error => {
    assert.equal(error.code, 'BUDGET_EXCEEDED');
    assert.equal(error.metrics.knownCostUsd, 0.02);
    assert.equal(error.metrics.models.length, 1);
    return true;
  });
  assert.equal(requests, 1);
  await assert.rejects(gateway.run({ modelId: 'draft', settings: { maxCostUsd: 0.01 } }), error => {
    assert.equal(error.code, 'BUDGET_EXCEEDED');
    assert.equal(error.metrics.costUsd, 0.02);
    return true;
  });
  assert.equal(requests, 2);
});

test('enforces 1 MiB SSE line length cap and 4 MiB SSE event size cap with GatewayError', async () => {
  assert.equal(MAX_SSE_LINE_BYTES, 1024 * 1024);
  assert.equal(MAX_SSE_EVENT_BYTES, 4 * 1024 * 1024);

  // 1. Oversized line without newline (chunk buffering before newline) throws GatewayError.
  const oversizeLineNoNewline = createGateway(env(), async () => streamResponse([
    'data: ' + 'a'.repeat(512 * 1024),
    'b'.repeat(512 * 1024 + 1),
  ]));
  await assert.rejects(oversizeLineNoNewline.run({ modelId: 'draft', prompt: 'x' }), error => {
    assert.equal(error.name, 'GatewayError');
    assert.equal(error.code, 'INVALID_UPSTREAM_RESPONSE');
    assert.match(error.message, /SSE line exceeded/);
    return true;
  });

  // 2. Oversized line terminated by newline throws GatewayError.
  const oversizeLineWithNewline = createGateway(env(), async () => streamResponse([
    'data: ' + 'a'.repeat(MAX_SSE_LINE_BYTES) + '\n\n',
  ]));
  await assert.rejects(oversizeLineWithNewline.run({ modelId: 'draft', prompt: 'x' }), error => {
    assert.equal(error.name, 'GatewayError');
    assert.equal(error.code, 'INVALID_UPSTREAM_RESPONSE');
    assert.match(error.message, /SSE line exceeded/);
    return true;
  });

  // 3. Multiple data: lines each under 1 MiB whose combined event exceeds 4 MiB throw GatewayError.
  const linePayload = 'c'.repeat(900 * 1024);
  const oversizeEvent = createGateway(env(), async () => streamResponse([
    `data: ${linePayload}\n`,
    `data: ${linePayload}\n`,
    `data: ${linePayload}\n`,
    `data: ${linePayload}\n`,
    `data: ${linePayload}\n\n`,
  ]));
  await assert.rejects(oversizeEvent.run({ modelId: 'draft', prompt: 'x' }), error => {
    assert.equal(error.name, 'GatewayError');
    assert.equal(error.code, 'INVALID_UPSTREAM_RESPONSE');
    assert.match(error.message, /SSE event exceeded/);
    return true;
  });

  // 4. Valid multi-event stream under both caps (with CRLF split across chunks) still succeeds.
  const normal = createGateway(env(), async () => streamResponse([
    'data: {"choices":[{"delta":{"content":"Part 1"}}]}\r',
    '\n\r\ndata: {"choices":[{"delta":{"content":" Part 2"}}]}\n\ndata: [DONE]\n\n',
  ]));
  const result = await normal.run({ modelId: 'draft', prompt: 'x' });
  assert.equal(result.output, 'Part 1 Part 2');
});
