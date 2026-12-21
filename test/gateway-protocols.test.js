import assert from 'node:assert/strict';
import test from 'node:test';
import { createGateway } from '../server/gateway.js';

const base = {
  SPECMARK_GATEWAY_URL: 'https://gateway.example/gateway',
  SPECMARK_GATEWAY_PROJECT: 'ExampleOrg/SampleProject',
  SPECMARK_GATEWAY_KEY: 'default-example-key',
  SPECMARK_GATEWAY_KEY_WRITER: 'writer-example-key',
  SPECMARK_GATEWAY_KEY_REVIEWER: 'reviewer-example-key',
};
const writer = {
  id: 'writer', protocol: 'responses', route: '/gateway/sample-writer/v1', upstreamModel: 'imaginary-writer-v2',
  credential: 'WRITER', instructions: 'Answer the supplied benchmark question.', streamOnly: true,
  allowTemperature: false, allowMaxTokens: false, reasoningSummaries: true, efforts: ['low', 'high'],
  inputUsdPerMillion: 2, outputUsdPerMillion: 4,
};
const reviewer = {
  id: 'reviewer', protocol: 'anthropic-messages', route: '/gateway/sample-reviewer/v1',
  upstreamModel: 'imaginary-reviewer-v3', credential: 'REVIEWER', instructions: 'A test system instruction.',
  maxTokens: 200, effortMap: { low: null }, inputUsdPerMillion: 1, outputUsdPerMillion: 2,
};
const gemini = {
  id: 'generator', protocol: 'gemini-generate-content', route: '/gateway/sample-generator/v1beta',
  upstreamModel: 'imaginary-generator-v4', effortMap: { low: 32 }, inputUsdPerMillion: 1, outputUsdPerMillion: 2,
};

const env = (models, overrides) => ({ ...base, SPECMARK_MODELS: JSON.stringify(models), ...overrides });
const json = body => Response.json(body);
const frame = (body, event) => `${event ? `event: ${event}\r\n` : ''}data: ${JSON.stringify(body)}\r\n\r\n`;
const sse = (frames, contentType) => {
  const bytes = new TextEncoder().encode(frames.join(''));
  const body = ReadableStream.from([...bytes].map(byte => Uint8Array.of(byte)));
  return {
    ok: true,
    status: 200,
    body,
    headers: new Headers(contentType ? { 'content-type': contentType } : undefined),
  };
};

test('routes Responses to Messages with separate app credentials and private route bindings', async () => {
  const calls = [];
  const events = [];
  const gateway = createGateway(env([writer, reviewer, { id: 'route', steps: ['writer', 'reviewer'] }]), async (url, options) => {
    calls.push({ url: String(url), ...options, body: JSON.parse(options.body) });
    if (calls.length === 1) return sse([
      frame({ type: 'response.metadata', private: 'private metadata' }),
      frame({ type: 'response.reasoning_text.delta', delta: 'raw thought' }),
      frame({ type: 'response.reasoning_summary_text.delta', delta: 'Public summary.' }),
      frame({ type: 'response.output_item.added', item: { type: 'function_call', call_id: 'safe-call', name: 'lookup' } }),
      frame({ type: 'response.output_item.done', item: { type: 'function_call', call_id: 'safe-call', name: 'lookup', arguments: 'private arguments' } }),
      frame({ delta: 'Draft: café' }, 'response.output_text.delta'),
      frame({ type: 'response.completed', response: {
        status: 'completed',
        output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Draft: café' }] }],
        usage: { input_tokens: 12, output_tokens: 6 },
      } }),
    ]);
    return json({
      type: 'message',
      content: [{ type: 'thinking', thinking: 'raw Anthropic thought' }, { type: 'text', text: 'Final answer.' }],
      usage: { input_tokens: 11, cache_creation_input_tokens: 2, cache_read_input_tokens: 1, output_tokens: 5, cost_usd: 0.01 },
    });
  });

  assert.deepEqual(gateway.models[0], {
    id: 'writer', label: 'writer', provider: 'gateway', efforts: ['low', 'high'], inputUsdPerMillion: 2, outputUsdPerMillion: 4,
  });
  const result = await gateway.run({
    modelId: 'route', prompt: 'Test prompt.', settings: { effort: 'low', stream: false, temperature: 0.2, maxTokens: 30, json: true },
    onEvent: event => events.push(event),
  });
  assert.deepEqual(calls.map(call => call.url), [
    'https://gateway.example/gateway/sample-writer/v1/responses',
    'https://gateway.example/gateway/sample-reviewer/v1/messages',
  ]);
  assert.deepEqual(calls.map(call => call.headers.authorization), ['Bearer writer-example-key', 'Bearer reviewer-example-key']);
  assert.ok(calls.every(call => call.redirect === 'manual' && call.headers['x-ais-project'] === base.SPECMARK_GATEWAY_PROJECT));
  assert.deepEqual(calls[0].body, {
    model: 'imaginary-writer-v2', input: [{ role: 'user', content: [{ type: 'input_text', text: 'Test prompt.' }] }],
    instructions: writer.instructions, stream: true, store: false, reasoning: { effort: 'low', summary: 'auto' },
    text: { format: { type: 'json_object' } },
  });
  assert.equal(calls[1].headers['anthropic-version'], '2023-06-01');
  assert.deepEqual(calls[1].body, {
    model: 'imaginary-reviewer-v3', messages: [{ role: 'user', content: 'Test prompt.\n\nDraft response:\nDraft: café\n\nReview the draft and provide the final answer.' }],
    system: [{ type: 'text', text: reviewer.instructions }], stream: false, max_tokens: 30, temperature: 0.2,
  });
  assert.equal(result.output, 'Final answer.');
  assert.equal(result.metrics.inputTokens, 26);
  assert.equal(result.metrics.outputTokens, 11);
  assert.equal(result.metrics.models[0].costUsd, 0.000048);
  assert.equal(result.metrics.costUsd, 0.010048);
  assert.ok(result.metrics.latencyMs >= result.metrics.ttftMs && result.metrics.ttftMs >= 0);
  assert.deepEqual(events.filter(event => event.type === 'output.delta').map(event => event.text), ['Draft: café']);
  assert.deepEqual(events.filter(event => event.type === 'reasoning.summary').map(event => event.text), ['Public summary.']);
  assert.deepEqual(events.filter(event => event.type === 'tool.called').map(event => [event.tool, event.toolCallId]), [['lookup', 'safe-call']]);
  assert.doesNotMatch(JSON.stringify({ result, events, models: gateway.models }), /private|raw .*thought|example-key|sample-writer|imaginary/);
});

test('combines split Messages usage and keeps thinking, tool arguments and split credentials private', async () => {
  const events = [];
  const gateway = createGateway(env([reviewer]), async (_url, { body }) => {
    const request = JSON.parse(body);
    assert.equal(request.max_tokens, 200);
    assert.equal(request.output_config.effort, 'high');
    return sse([
      frame({ type: 'message_start', message: { usage: { input_tokens: 4, cache_read_input_tokens: 2, output_tokens: 1 } } }),
      frame({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'raw thought' } }),
      frame({ type: 'content_block_start', content_block: { type: 'tool_use', id: 'call-1', name: 'lookup', input: { hidden: true } } }),
      frame({ type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: 'private tool arguments' } }),
      frame({ type: 'content_block_start', content_block: { type: 'text', text: 'Answer ' } }),
      frame({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'reviewer-exam' } }),
      frame({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'ple-key.' } }),
      frame({ type: 'message_delta', usage: { output_tokens: 7 } }),
      frame({}, 'message_stop'),
    ], 'text/event-stream');
  });
  const result = await gateway.run({ modelId: 'reviewer', settings: { effort: 'high' }, onEvent: event => events.push(event) });
  assert.equal(result.output, 'Answer [REDACTED].');
  assert.equal(result.metrics.inputTokens, 6);
  assert.equal(result.metrics.outputTokens, 7);
  assert.equal(result.metrics.costUsd, 0.00002);
  assert.equal(events.find(event => event.type === 'tool.called').tool, 'lookup');
  assert.doesNotMatch(JSON.stringify(events), /hidden|private tool|raw thought|reviewer-exam/);
});

test('uses Gemini generateContent JSON and streams through the last usage frame', async () => {
  const calls = [];
  const events = [];
  const usageMetadata = { promptTokenCount: 3, toolUsePromptTokenCount: 1, candidatesTokenCount: 2, thoughtsTokenCount: 3 };
  const answer = text => ({ candidates: [{ content: { parts: [
    { thought: true, text: 'raw thought', thoughtSignature: 'hidden signature' },
    { functionCall: { name: 'lookup', id: 'call-2', args: { private: true } } },
    { text },
  ] }, finishReason: 'STOP' }] });
  const gateway = createGateway(env([gemini]), async (url, options) => {
    calls.push({ url: String(url), ...options, body: JSON.parse(options.body) });
    return calls.length === 1 ? json({ ...answer('{"ok":true}'), usageMetadata })
      : sse([frame(answer('Streamed.')), frame({ usageMetadata })], 'text/event-stream');
  });
  const buffered = await gateway.run({ modelId: 'generator', prompt: 'Question', settings: {
    stream: false, json: true, effort: 'low', maxTokens: 100, temperature: 0,
  }, onEvent: event => events.push(event) });
  const streamed = await gateway.run({ modelId: 'generator', settings: { effort: 'high' }, onEvent: event => events.push(event) });
  assert.deepEqual(calls.map(call => call.url), [
    'https://gateway.example/gateway/sample-generator/v1beta/models/imaginary-generator-v4:generateContent',
    'https://gateway.example/gateway/sample-generator/v1beta/models/imaginary-generator-v4:streamGenerateContent?alt=sse',
  ]);
  assert.deepEqual(calls[0].body, {
    contents: [{ role: 'user', parts: [{ text: 'Question' }] }],
    generationConfig: { responseMimeType: 'application/json', thinkingConfig: { thinkingBudget: 32 }, maxOutputTokens: 100, temperature: 0 },
  });
  assert.deepEqual(calls[1].body.generationConfig.thinkingConfig, { thinkingLevel: 'HIGH' });
  assert.equal(calls[0].headers.authorization, 'Bearer default-example-key');
  assert.equal(buffered.output, '{"ok":true}');
  assert.equal(buffered.metrics.ttftMs, null);
  assert.equal(streamed.output, 'Streamed.');
  for (const run of [buffered, streamed]) {
    assert.equal(run.metrics.inputTokens, 4);
    assert.equal(run.metrics.outputTokens, 5);
    assert.equal(run.metrics.costUsd, 0.000014);
  }
  assert.equal(events.filter(event => event.type === 'tool.called').length, 2);
  assert.doesNotMatch(JSON.stringify(events), /raw thought|hidden signature|private/);
});

test('handles Responses JSON and rejects a partial typed stream without leaking error details', async () => {
  const model = { ...writer, streamOnly: false };
  const complete = createGateway(env([model]), async (_url, { body }) => {
    assert.equal(JSON.parse(body).stream, false);
    return json({ status: 'completed', output: [
      { type: 'reasoning', content: [{ type: 'reasoning_text', text: 'raw thought' }], summary: [{ type: 'summary_text', text: 'Safe summary' }] },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Answer' }] },
    ] });
  });
  const events = [];
  const result = await complete.run({ modelId: 'writer', settings: { stream: false }, onEvent: event => events.push(event) });
  assert.equal(result.output, 'Answer');
  assert.equal(result.metrics.inputTokens, null);
  assert.equal(result.metrics.costUsd, null);
  assert.equal(events.find(event => event.type === 'reasoning.summary').text, 'Safe summary');
  assert.doesNotMatch(JSON.stringify(events), /raw thought/);

  const failed = createGateway(env([model]), async () => sse([
    frame({ type: 'response.output_text.delta', delta: 'Partial' }),
    frame({ type: 'response.incomplete', response: { usage: { input_tokens: 5 }, incomplete_details: { reason: 'private-detail' } } }),
  ]));
  await assert.rejects(failed.run({ modelId: 'writer' }), error => {
    assert.equal(error.code, 'UPSTREAM_ERROR');
    assert.equal(error.metrics.inputTokens, 5);
    assert.equal(error.metrics.outputTokens, null);
    assert.equal(error.metrics.costUsd, null);
    assert.equal(error.metrics.models.length, 0);
    assert.doesNotMatch(error.message, /private-detail/);
    return true;
  });
});

test('rejects invalid routes, aliases and route steps before sending a request', async () => {
  const fetch = () => assert.fail('Invalid configuration reached fetch');
  const invalid = [
    [env([{ ...writer, route: '//elsewhere.example/gateway/sample/v1' }])],
    [env([{ ...writer, route: 'https://gateway.example/gateway/sample/v1' }])],
    [env([{ ...writer, route: '/gateway/one/%2e%2e/two/v1' }])],
    [env([{ ...writer, route: '/gateway/one/../two/v1' }])],
    [env([{ ...writer, route: '/gateway/sample/v1?token=other' }])],
    [env([{ ...writer, route: '/v1' }])],
    [env([{ ...writer, credential: 'SOME_OTHER_ENV' }], { SOME_OTHER_ENV: 'unrelated' })],
    [env([{ ...writer, credential: 'writer-example-key' }])],
    [env([{ ...writer, protocol: 'unknown' }])],
    [env([writer, { id: 'route', steps: ['writer', 'missing'] }])],
    [env([writer, { id: 'route', steps: ['writer', 'route'] }])],
    [env([writer, { ...writer }])],
    [env([writer], { SPECMARK_GATEWAY_PROJECT: undefined })],
    [env([writer], { SPECMARK_GATEWAY_URL: 'https://user:secret@gateway.example' })],
    [env([writer], { SPECMARK_GATEWAY_URL: 'http://gateway.example' })],
  ];
  for (const [config] of invalid) {
    const gateway = createGateway(config, fetch);
    assert.equal(gateway.configured, false);
    await assert.rejects(gateway.run({ modelId: 'writer' }), { code: 'NOT_CONFIGURED' });
  }
  const needsLimit = createGateway(env([{ ...reviewer, maxTokens: undefined }]), fetch);
  await assert.rejects(needsLimit.run({ modelId: 'reviewer' }), {
    code: 'INVALID_SETTINGS', metrics: { inputTokens: null, outputTokens: null, costUsd: null, latencyMs: null, ttftMs: null, models: [] },
  });
});

test('blocks native 3xx responses and forwards the abort signal to each request', async () => {
  const controller = new AbortController();
  let calls = 0;
  const gateway = createGateway(env([writer]), async (_url, options) => {
    calls += 1;
    assert.equal(options.redirect, 'manual');
    assert.equal(options.signal, controller.signal);
    return Response.redirect('https://elsewhere.example/v1/responses', 307);
  });
  await assert.rejects(gateway.run({ modelId: 'writer', signal: controller.signal }), { code: 'UNEXPECTED_REDIRECT' });
  controller.abort();
  await assert.rejects(gateway.run({ modelId: 'writer', signal: controller.signal }), { code: 'CANCELLED' });
  assert.equal(calls, 1);
});
