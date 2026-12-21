import test from 'node:test';
import assert from 'node:assert/strict';
import { createGateway } from '../server/gateway.js';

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

test('supports non-stream JSON responses and does not expose hidden reasoning', async () => {
  const events = [];
  const gateway = createGateway(env(), async () => ({
    ok: true,
    status: 200,
    async json() { return { choices: [{ message: { content: '{"ok":true}', reasoning: 'secret chain' } }], usage: { input_tokens: 2, output_tokens: 4, cost_usd: 0.7 } }; },
  }));
  const result = await gateway.run({ modelId: 'draft', prompt: 'JSON', settings: { stream: false, responseFormat: { type: 'json_object' } }, onEvent: (event) => events.push(event) });
  assert.equal(result.output, '{"ok":true}');
  assert.equal(result.metrics.costUsd, 0.7);
  assert.equal(events.some((event) => event.text?.includes('secret')), false);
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
