import assert from 'node:assert/strict';
import test from 'node:test';
import { createGateway } from '../server/gateway.js';
import { messages } from '../server/providers/messages.js';

const base = {
  SPECMARK_GATEWAY_URL: 'https://gateway.example/gateway',
  SPECMARK_GATEWAY_PROJECT: 'ExampleOrg/SampleProject',
  SPECMARK_GATEWAY_KEY: 'default-example-key',
  SPECMARK_GATEWAY_KEY_WRITER: 'writer-example-key',
  SPECMARK_GATEWAY_KEY_REVIEWER: 'reviewer-example-key',
};
const writer = {
  id: 'writer', protocol: 'responses', route: '/gateway/sample-writer', upstreamModel: 'imaginary-writer-v2',
  credential: 'WRITER', instructions: 'Answer the supplied benchmark question.', streamOnly: true,
  allowTemperature: false, allowMaxTokens: false, reasoningSummaries: true, efforts: ['low', 'high'],
  inputUsdPerMillion: 2, outputUsdPerMillion: 4,
};
const reviewer = {
  id: 'reviewer', protocol: 'anthropic-messages', route: '/gateway/sample-reviewer/v1',
  upstreamModel: 'imaginary-reviewer-v3', credential: 'REVIEWER', instructions: 'A test system instruction.',
  maxTokens: 200, efforts: ['low', 'high'], effortMap: { low: null },
  inputUsdPerMillion: 1, outputUsdPerMillion: 2, cacheReadUsdPerMillion: 0.1, cacheWriteUsdPerMillion: 1.25,
};
const gemini = {
  id: 'generator', protocol: 'gemini-generate-content', route: '/gateway/sample-generator/v1beta',
  upstreamModel: 'imaginary-generator-v4', efforts: ['low', 'high'], effortMap: { low: 32 },
  inputUsdPerMillion: 1, outputUsdPerMillion: 2, cacheReadUsdPerMillion: 0.2,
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
        status: 'completed', model: 'imaginary-writer-effective',
        output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Draft: café' }] }],
        usage: { input_tokens: 12, output_tokens: 6 },
      } }),
    ]);
    return json({
      type: 'message', model: 'imaginary-reviewer-effective',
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
    'https://gateway.example/gateway/sample-writer/responses',
    'https://gateway.example/gateway/sample-reviewer/v1/messages',
  ]);
  assert.deepEqual(calls.map(call => call.headers.authorization), ['Bearer writer-example-key', 'Bearer reviewer-example-key']);
  assert.ok(calls.every(call => call.redirect === 'manual' && call.headers['x-ais-project'] === base.SPECMARK_GATEWAY_PROJECT));
  assert.deepEqual(calls[0].body, {
    model: 'imaginary-writer-v2', input: [{ role: 'user', content: [{ type: 'input_text', text: 'Test prompt.' }] }],
    instructions: writer.instructions, stream: true, store: false, reasoning: { effort: 'low', summary: 'detailed' },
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
  assert.equal(result.metrics.costBasis, 'mixed');
  assert.deepEqual(result.metrics.models.map(model => [model.responseModel, model.modelSource, model.appliedEffort]), [
    ['imaginary-writer-effective', 'response_body', 'low'],
    ['imaginary-reviewer-effective', 'response_body', null],
  ]);
  assert.deepEqual(result.metrics.models.map(model => model.effectiveSettings.stream), [true, false]);
  assert.ok(result.metrics.latencyMs >= result.metrics.ttftMs && result.metrics.ttftMs >= 0);
  assert.deepEqual(events.filter(event => event.type === 'output.delta').map(event => event.text), ['Draft: café']);
  assert.deepEqual(events.filter(event => event.type === 'reasoning.summary').map(event => event.text), ['raw thought', 'Public summary.', 'raw Anthropic thought']);
  assert.deepEqual(events.filter(event => event.type === 'tool.called').map(event => [event.tool, event.toolCallId]), [['lookup', 'safe-call']]);
  assert.doesNotMatch(JSON.stringify({ result, events, models: gateway.models }), /private|example-key|sample-writer|sample-reviewer/);
  assert.doesNotMatch(JSON.stringify(gateway.models), /imaginary/);
});

test('inherits the unversioned Responses app base and preserves native Fast reporting', async () => {
  const calls = [];
  const model = {
    ...writer, route: undefined, modes: ['fast'], modeMap: { fast: { serviceTier: 'fast' } },
  };
  const gateway = createGateway(env([model], {
    SPECMARK_GATEWAY_URL: 'https://gateway.example/gateway/sample-writer/',
  }), async (url, { body }) => {
    calls.push(String(url));
    assert.equal(JSON.parse(body).service_tier, 'fast');
    return json({
      model: 'imaginary-writer-effective', service_tier: 'fast',
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Answer.' }] }],
    });
  });

  const result = await gateway.run({ modelId: 'writer', settings: { mode: 'fast' } });
  assert.deepEqual(calls, ['https://gateway.example/gateway/sample-writer/responses']);
  assert.equal(result.metrics.models[0].appliedMode, 'fast');
  assert.equal(result.metrics.models[0].responseServiceTier, 'fast');
});

test('uses an explicitly configured versioned Responses route for legacy gateways', async () => {
  const calls = [];
  const gateway = createGateway(env([{ ...writer, route: '/legacy/writer/v1' }], {
    SPECMARK_GATEWAY_URL: 'https://legacy.example',
  }), async url => {
    calls.push(String(url));
    return json({
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Answer.' }] }],
    });
  });

  await gateway.run({ modelId: 'writer' });
  assert.deepEqual(calls, ['https://legacy.example/legacy/writer/v1/responses']);
});

test('combines split Messages usage, streams thinking as reasoning.summary, and keeps tool arguments and credentials private', async () => {
  const events = [];
  const gateway = createGateway(env([reviewer]), async (_url, { body }) => {
    const request = JSON.parse(body);
    assert.equal(request.max_tokens, 200);
    assert.equal(request.output_config.effort, 'high');
    return sse([
      frame({ type: 'message_start', message: { model: 'imaginary-reviewer-stream', usage: {
        input_tokens: 4, cache_read_input_tokens: 2, cache_creation_input_tokens: 3, output_tokens: 1,
      } } }),
      frame({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'live thinking chunk' } }),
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
  assert.equal(result.metrics.inputTokens, 9);
  assert.equal(result.metrics.uncachedInputTokens, 4);
  assert.equal(result.metrics.cacheReadTokens, 2);
  assert.equal(result.metrics.cacheWriteTokens, 3);
  assert.equal(result.metrics.outputTokens, 7);
  assert.equal(result.metrics.costUsd, 0.00002195);
  assert.equal(result.metrics.models[0].responseModel, 'imaginary-reviewer-stream');
  assert.equal(result.metrics.models[0].modelSource, 'stream_start');
  assert.equal(events.find(event => event.type === 'tool.called').tool, 'lookup');
  assert.deepEqual(events.filter(event => event.type === 'reasoning.summary').map(event => event.text), ['live thinking chunk']);
  assert.doesNotMatch(JSON.stringify(events), /hidden|private tool|reviewer-exam/);
});

test('uses Gemini generateContent JSON and streams through the last usage frame', async () => {
  const calls = [];
  const events = [];
  const usageMetadata = { promptTokenCount: 3, toolUsePromptTokenCount: 1, candidatesTokenCount: 2, thoughtsTokenCount: 3 };
  const answer = text => ({ modelVersion: 'imaginary-generator-effective', candidates: [{ content: { parts: [
    { thought: true, text: 'raw thought', thoughtSignature: 'hidden signature' },
    { functionCall: { name: 'lookup', id: 'call-2', args: { private: true } } },
    { text },
  ] }, finishReason: 'STOP' }] });
  const gateway = createGateway(env([gemini]), async (url, options) => {
    calls.push({ url: String(url), ...options, body: JSON.parse(options.body) });
    return calls.length === 1 ? json({ ...answer('{"ok":true}'), usageMetadata: { ...usageMetadata, cachedContentTokenCount: 2 } })
      : sse([frame(answer('Streamed.')), frame({ usageMetadata }), frame({ usageMetadata: { cachedContentTokenCount: 2 } })],
        'text/event-stream');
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
    generationConfig: { responseMimeType: 'application/json', thinkingConfig: { thinkingBudget: 32, includeThoughts: true }, maxOutputTokens: 100, temperature: 0 },
  });
  assert.deepEqual(calls[1].body.generationConfig.thinkingConfig, { thinkingLevel: 'HIGH', includeThoughts: true });
  assert.equal(calls[0].headers.authorization, 'Bearer default-example-key');
  assert.equal(buffered.output, '{"ok":true}');
  assert.equal(buffered.metrics.ttftMs, null);
  assert.equal(streamed.output, 'Streamed.');
  for (const run of [buffered, streamed]) {
    assert.equal(run.metrics.inputTokens, 4);
    assert.equal(run.metrics.outputTokens, 5);
    assert.equal(run.metrics.uncachedInputTokens, 2);
    assert.equal(run.metrics.cacheReadTokens, 2);
    assert.equal(run.metrics.reasoningTokens, 3);
    assert.equal(run.metrics.costUsd, 0.0000124);
    assert.equal(run.metrics.models[0].responseModel, 'imaginary-generator-effective');
  }
  assert.equal(events.filter(event => event.type === 'tool.called').length, 2);
  assert.deepEqual(events.filter(event => event.type === 'reasoning.summary').map(event => event.text), ['raw thought', 'raw thought']);
  assert.doesNotMatch(JSON.stringify(events), /hidden signature|private/);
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
    [env([{ ...writer, route: '/gateway' }])],
    [env([{ ...writer, route: '/gateway/sample/responses' }])],
    [env([{ ...writer, route: '/gateway/sample/v2' }])],
    [env([{ ...writer, route: '/gateway/%2e%2e' }])],
    [env([{ ...writer, route: '/gateway/sample?token=other' }])],
    [env([{ ...reviewer, id: 'writer', route: '/gateway/sample' }])],
    [env([{ ...gemini, id: 'writer', route: '/gateway/sample' }])],
    [env([{ ...writer, protocol: 'chat-completions' }])],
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
  const needsLimit = createGateway(env([{ ...reviewer, maxTokens: undefined, allowMaxTokens: false }]), fetch);
  await assert.rejects(needsLimit.run({ modelId: 'reviewer' }), error => {
    assert.equal(error.code, 'INVALID_SETTINGS');
    assert.equal(error.metrics.knownCostUsd, null);
    assert.equal(error.metrics.latencyMs, null);
    assert.deepEqual(error.metrics.models, []);
    return true;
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

test('advertises named effort choices and applies each step capability and default', async () => {
  const configs = [
    writer,
    { ...reviewer, effort: 'medium', efforts: ['medium'] },
    { ...gemini, allowEffort: false, effort: 'high' },
    { id: 'route', steps: ['writer', 'reviewer', 'generator'], instructions: 'internal route instruction' },
  ];
  const calls = [];
  const gateway = createGateway(env(configs), async (_url, { body }) => {
    calls.push(JSON.parse(body));
    return [
      json({ status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Draft' }] }] }),
      json({ type: 'message', content: [{ type: 'text', text: 'Review' }] }),
      json({ candidates: [{ content: { parts: [{ text: 'Final' }] } }] }),
    ][calls.length - 1];
  });
  assert.deepEqual(gateway.models.map(model => model.efforts), [['low', 'high'], ['medium'], [], ['low', 'high', 'medium']]);
  assert.doesNotMatch(JSON.stringify(gateway.models), /internal route instruction/);
  const result = await gateway.run({ modelId: 'route', settings: { effort: 'high' } });
  assert.deepEqual([
    calls[0].reasoning.effort, calls[1].output_config.effort, calls[2].generationConfig.thinkingConfig,
  ], ['high', 'medium', { includeThoughts: true }]);
  assert.deepEqual(result.metrics.models.map(model => model.appliedEffort), ['high', 'medium', null]);
  assert.equal(result.metrics.models[2].modelSource, 'missing');
  assert.equal(result.metrics.models[2].responseModel, null);
});

test('redacts inactive aliases and overlapping credentials before emissions and draft forwarding', async () => {
  const aliases = {
    SPECMARK_GATEWAY_KEY_EXTRA: 'sample-prefix-secret',
    SPECMARK_GATEWAY_KEY_OVERLAP: 'sample-prefix',
  };
  const events = [];
  let reviewRequest;
  const configs = [{ ...writer, label: 'Writer sample-prefix-secret' }, reviewer,
    { id: 'route', steps: ['writer', 'reviewer'] }];
  const gateway = createGateway(env(configs, aliases), async (url, { body }) => {
    if (String(url).endsWith('/messages')) {
      reviewRequest = JSON.parse(body);
      return json({ content: [{ type: 'text', text: 'Review for default-example-key' }] });
    }
    return sse([
      frame({ type: 'response.created', response: { model: 'release-sample-prefix-secret' } }),
      frame({ type: 'response.output_text.delta', delta: 'Draft sample-prefix' }),
      frame({ type: 'response.output_text.delta', delta: '-secret and reviewer-exam' }),
      frame({ type: 'response.output_text.delta', delta: 'ple-key.' }),
      frame({ type: 'response.reasoning_summary_text.delta', delta: 'writer-example' }),
      frame({ type: 'response.reasoning_summary_text.delta', delta: '-key' }),
      frame({ type: 'response.output_item.added', item: {
        type: 'function_call', call_id: 'reviewer-example-key', name: 'sample-prefix-secret', arguments: 'hidden-tool-input',
      } }),
      frame({ type: 'response.completed', response: { status: 'completed' } }),
    ]);
  });
  const result = await gateway.run({ modelId: 'route', prompt: 'Question sample-prefix-secret', onEvent: event => events.push(event) });
  assert.equal(result.output, 'Review for [REDACTED]');
  assert.equal(result.metrics.models[0].responseModel, 'release-[REDACTED]');
  assert.equal(events.filter(event => event.type === 'output.delta').map(event => event.text).join(''),
    'Draft [REDACTED] and [REDACTED].');
  assert.match(reviewRequest.messages[0].content, /Question \[REDACTED\][\s\S]*Draft \[REDACTED\] and \[REDACTED\]\./);
  assert.doesNotMatch(JSON.stringify({ result, events, reviewRequest, models: gateway.models }),
    /example-key|sample-prefix|hidden-tool-input/);
});

test('prices Responses cache reads and reasoning once and gives gateway-reported zero precedence', async () => {
  const model = { ...writer, streamOnly: false, cacheReadUsdPerMillion: 0.5, reasoningUsdPerMillion: 5 };
  const run = async usage => {
    const gateway = createGateway(env([model]), async () => json({
      status: 'completed',
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Answer' }] }],
      usage,
    }));
    return (await gateway.run({ modelId: 'writer', settings: { stream: false } })).metrics;
  };
  const usage = {
    input_tokens: 12, input_tokens_details: { cached_tokens: 8 },
    output_tokens: 6, output_tokens_details: { reasoning_tokens: 5 },
  };
  const estimated = await run(usage);
  assert.deepEqual([estimated.inputTokens, estimated.uncachedInputTokens, estimated.cacheReadTokens,
    estimated.outputTokens, estimated.reasoningTokens], [12, 4, 8, 6, 5]);
  assert.equal(estimated.costUsd, 0.000041);
  assert.equal(estimated.costBasis, 'tariff_estimate');
  const charged = await run({ ...usage, cost_usd: 0 });
  assert.equal(charged.costUsd, 0);
  assert.equal(charged.knownCostUsd, 0);
  assert.equal(charged.costBasis, 'gateway_reported');
});

test('Anthropic messages handles thinking_delta, stop_reason, and raises default max_tokens for high/max effort', async () => {
  assert.deepEqual(
    messages.frame({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'step 1' } }),
    { thinking: 'step 1' },
  );
  assert.deepEqual(
    messages.frame({ type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 8192 } }),
    { responseSpeed: undefined, usage: { outputTokens: 8192 }, stopReason: 'max_tokens' },
  );
  const parsedJson = messages.json({
    type: 'message',
    model: 'claude-opus-5-5',
    stop_reason: 'max_tokens',
    content: [{ type: 'thinking', thinking: 'long reasoning' }],
    usage: { input_tokens: 100, output_tokens: 8192 },
  });
  assert.equal(parsedJson.stopReason, 'max_tokens');
  assert.equal(parsedJson.thinking, 'long reasoning');
  assert.equal(parsedJson.output, '');

  // Adequate max_tokens headroom: Claude 5.x/6.x+ non-Haiku defaults to 128000 (upgrading legacy 8192/64000),
  // while Claude 4.x, Haiku, and unknown models fall back to 64000; explicit overrides are always respected.
  assert.equal(messages.payload('claude-opus-5-5', 'hi', { maxTokens: 8192, effort: 'max' }, true).max_tokens, 128000);
  assert.equal(messages.payload('claude-opus-5-5', 'hi', { maxTokens: 64000, effort: 'high' }, true).max_tokens, 128000);
  assert.equal(messages.payload('claude-opus-5-5', 'hi', { maxTokens: 8192, effort: 'low' }, true).max_tokens, 128000);
  assert.equal(messages.payload('claude-opus-5-5', 'hi', { effort: 'max' }, true).max_tokens, 128000);
  assert.equal(messages.payload('claude-sonnet-6-0', 'hi', {}, true).max_tokens, 128000);
  assert.equal(messages.payload('claude-haiku-5-5', 'hi', {}, true).max_tokens, 64000);
  assert.equal(messages.payload('claude-opus-4-1', 'hi', {}, true).max_tokens, 64000);
  assert.equal(messages.payload('claude-unknown', 'hi', {}, true).max_tokens, 64000);
  assert.equal(messages.payload('claude-opus-5-5', 'hi', { maxTokens: 64000, effort: 'max', explicitMaxTokens: true }, true).max_tokens, 64000);
  assert.equal(messages.payload('claude-opus-5-5', 'hi', { maxTokens: 4096, effort: 'max', explicitMaxTokens: true }, true).max_tokens, 4096);
  assert.equal(messages.payload('claude-opus-5-5', 'hi', { maxTokens: 160000, explicitMaxTokens: true }, true).max_tokens, 160000);

  // End-to-end gateway test: legacy default 8192 upgrades to 128000 for Claude 5.x on effort: max,
  // and max_tokens exhaustion during thinking produces MAX_TOKENS_EXHAUSTED without leaking raw thinking.
  const claudeDefault = {
    ...reviewer,
    id: 'claude-default',
    upstreamModel: 'claude-opus-5-5',
    maxTokens: 8192,
    efforts: ['low', 'medium', 'high', 'max'],
    effortMap: undefined,
  };
  const requests = [];
  const events = [];
  const gateway = createGateway(env([claudeDefault]), async (_url, { body }) => {
    requests.push(JSON.parse(body));
    return sse([
      frame({ type: 'message_start', message: { model: 'claude-opus-5-5', usage: { input_tokens: 50, output_tokens: 1 } } }),
      frame({ type: 'content_block_start', content_block: { type: 'thinking', thinking: '' } }),
      frame({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'secret chain of thought' } }),
      frame({ type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 128000 } }),
      frame({}, 'message_stop'),
    ], 'text/event-stream');
  });

  await assert.rejects(
    gateway.run({ modelId: 'claude-default', settings: { effort: 'max' }, onEvent: event => events.push(event) }),
    error => {
      assert.equal(error.code, 'MAX_TOKENS_EXHAUSTED');
      assert.equal(error.stopReason, 'max_tokens');
      assert.equal(error.thinkingExhausted, true);
      assert.equal(error.metrics.outputTokens, 128000);
      assert.equal(error.metrics.failedStep.effectiveSettings.maxTokens, 128000);
      return true;
    },
  );
  assert.equal(requests[0].max_tokens, 128000);
  assert.deepEqual(events.filter(event => event.type === 'reasoning.summary').map(event => event.text), ['secret chain of thought']);
});

test('streams reasoning.summary across responses (default on), messages, gemini, and chat adapters', async () => {
  const responsesDefault = {
    id: 'codex-default', protocol: 'responses', route: '/gateway/codex-default/v1',
    upstreamModel: 'gpt-6.2-sol', efforts: ['low', 'high'],
  };
  const responsesOptOut = {
    id: 'codex-optout', protocol: 'responses', route: '/gateway/codex-optout/v1',
    upstreamModel: 'gpt-6.2-sol', reasoningSummaries: false,
  };
  const chatReasoning = {
    id: 'grok-reason', protocol: 'chat-completions', route: '/gateway/grok-reason/v1',
    upstreamModel: 'grok-4', efforts: ['low', 'high'],
  };
  const geminiZero = {
    id: 'gemini-zero', protocol: 'gemini-generate-content', route: '/gateway/gemini-zero/v1beta',
    upstreamModel: 'gemini-4-neon', efforts: ['off', 'high'], effortMap: { off: 0, high: 'high' },
  };
  const calls = [];
  const gateway = createGateway(env([responsesDefault, responsesOptOut, chatReasoning, geminiZero]), async (url, { body }) => {
    const parsed = JSON.parse(body);
    calls.push({ url: String(url), body: parsed });
    if (String(url).includes('/codex-default/')) {
      return sse([
        frame({ type: 'response.reasoning_summary_text.delta', delta: 'Planning ' }),
        frame({ type: 'response.reasoning_summary_text.delta', delta: 'steps.' }),
        frame({ type: 'response.output_text.delta', delta: 'Done.' }),
        frame({ type: 'response.completed', response: { status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done.' }] }] } }),
      ]);
    }
    if (String(url).includes('/codex-optout/')) {
      return json({ status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Quiet.' }] }] });
    }
    if (String(url).includes('/grok-reason/')) {
      return sse([
        frame({ choices: [{ delta: { reasoning_content: 'Checking ' } }] }),
        frame({ choices: [{ delta: { reasoning: 'options.' } }] }),
        frame({ choices: [{ delta: { content: 'Chat answer.' } }] }),
        'data: [DONE]\r\n\r\n',
      ], 'text/event-stream');
    }
    return sse([
      frame({ candidates: [{ content: { parts: [{ thought: true, text: 'Gemini thinking...' }] } }] }),
      frame({ candidates: [{ content: { parts: [{ text: 'Gemini answer.' }] }, finishReason: 'STOP' }] }),
    ], 'text/event-stream');
  });

  const responsesEvents = [];
  await gateway.run({ modelId: 'codex-default', prompt: 'Hi', onEvent: e => responsesEvents.push(e) });
  assert.deepEqual(calls[0].body.reasoning, { summary: 'detailed' });
  assert.equal(responsesEvents.filter(e => e.type === 'reasoning.summary').map(e => e.text).join(''), 'Planning steps.');

  await gateway.run({ modelId: 'codex-optout', prompt: 'Hi', settings: { stream: false } });
  assert.equal(calls[1].body.reasoning, undefined);

  const chatEvents = [];
  const chatResult = await gateway.run({ modelId: 'grok-reason', prompt: 'Hi', onEvent: e => chatEvents.push(e) });
  assert.equal(chatResult.output, 'Chat answer.');
  assert.equal(chatEvents.filter(e => e.type === 'reasoning.summary').map(e => e.text).join(''), 'Checking options.');

  const geminiEvents = [];
  const geminiResult = await gateway.run({ modelId: 'gemini-zero', prompt: 'Hi', settings: { effort: 'high' }, onEvent: e => geminiEvents.push(e) });
  assert.equal(geminiResult.output, 'Gemini answer.');
  assert.deepEqual(calls[3].body.generationConfig.thinkingConfig, { thinkingLevel: 'HIGH', includeThoughts: true });
  assert.deepEqual(geminiEvents.filter(e => e.type === 'reasoning.summary').map(e => e.text), ['Gemini thinking...']);

  await gateway.run({ modelId: 'gemini-zero', prompt: 'Hi', settings: { effort: 'off' } });
  assert.deepEqual(calls[4].body.generationConfig.thinkingConfig, { thinkingBudget: 0 });

  await gateway.run({ modelId: 'gemini-zero', prompt: 'Hi' });
  assert.deepEqual(calls[5].body.generationConfig.thinkingConfig, { includeThoughts: true });
});

test('Anthropic messages enables adaptive summarized thinking unless temperature is set or reasoningSummaries is false', async () => {
  const withThinking = messages.payload('claude-sonnet-5-6', 'hi', { reasoningSummaries: true }, true);
  assert.deepEqual(withThinking.thinking, { type: 'adaptive', display: 'summarized' });
  assert.equal(withThinking.max_tokens, 128000);

  const withTemp = messages.payload('claude-sonnet-5-6', 'hi', { reasoningSummaries: true, temperature: 0.3 }, true);
  assert.equal(withTemp.thinking, undefined);
  assert.equal(withTemp.temperature, 0.3);

  const optedOut = messages.payload('claude-sonnet-5-6', 'hi', { reasoningSummaries: false }, true);
  assert.equal(optedOut.thinking, undefined);

  const calls = [];
  const claudeLive = {
    id: 'claude-live', protocol: 'anthropic-messages', route: '/gateway/claude-live/v1',
    upstreamModel: 'claude-sonnet-5-6', credential: 'REVIEWER',
  };
  const claudeQuiet = {
    ...claudeLive, id: 'claude-quiet', reasoningSummaries: false,
  };
  const gateway = createGateway(env([claudeLive, claudeQuiet]), async (_url, { body }) => {
    calls.push(JSON.parse(body));
    return sse([
      frame({ type: 'message_start', message: { model: 'claude-sonnet-5-6', usage: { input_tokens: 10, output_tokens: 1 } } }),
      frame({ type: 'content_block_start', content_block: { type: 'thinking', thinking: 'Start ' } }),
      frame({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'more.' } }),
      frame({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Answer.' } }),
      frame({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 12 } }),
      frame({}, 'message_stop'),
    ], 'text/event-stream');
  });

  const events = [];
  const result = await gateway.run({ modelId: 'claude-live', prompt: 'Hi', onEvent: e => events.push(e) });
  assert.equal(result.output, 'Answer.');
  assert.deepEqual(calls[0].thinking, { type: 'adaptive', display: 'summarized' });
  assert.equal(calls[0].max_tokens, 128000);
  assert.equal(events.filter(e => e.type === 'reasoning.summary').map(e => e.text).join(''), 'Start more.');

  await gateway.run({ modelId: 'claude-quiet', prompt: 'Hi' });
  assert.equal(calls[1].thinking, undefined);
});

test('Responses frame parses all reasoning summary and text stream events without duplicating snapshot summaries', async () => {
  const { responses } = await import('../server/providers/responses.js');
  assert.deepEqual(
    responses.frame({ type: 'response.reasoning_summary_text.delta', delta: 'Summary delta' }),
    { summaries: ['Summary delta'] },
  );
  assert.deepEqual(
    responses.frame({ type: 'response.reasoning_text.delta', delta: 'Reasoning delta' }),
    { summaries: ['Reasoning delta'] },
  );
  assert.deepEqual(
    responses.frame({ type: 'response.reasoning_summary_part.added', part: { text: 'Part text' } }),
    { summaries: ['Part text'] },
  );
  assert.deepEqual(
    responses.frame({
      type: 'response.output_item.done',
      item: { type: 'reasoning', summary: [{ type: 'summary_text', text: 'Done summary' }] },
    }),
    { summaries: ['Done summary'], snapshot: true },
  );

  // When delta events already streamed reasoning, output_item.done snapshot is not duplicated.
  const events = [];
  const gateway = createGateway(env([writer]), async () => sse([
    frame({ type: 'response.reasoning_summary_text.delta', delta: 'Chunk 1. ' }),
    frame({ type: 'response.reasoning_text.delta', delta: 'Chunk 2.' }),
    frame({ type: 'response.output_item.done', item: { type: 'reasoning', summary: [{ type: 'summary_text', text: 'Chunk 1. Chunk 2.' }] } }),
    frame({ type: 'response.output_text.delta', delta: 'Final.' }),
    frame({ type: 'response.completed', response: { status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Final.' }] }] } }),
  ]));
  await gateway.run({ modelId: 'writer', prompt: 'Hi', onEvent: e => events.push(e) });
  assert.deepEqual(events.filter(e => e.type === 'reasoning.summary').map(e => e.text), ['Chunk 1. ', 'Chunk 2.']);

  // When only output_item.done carries reasoning summary (no prior deltas), emit it once.
  const snapshotEvents = [];
  const snapshotGateway = createGateway(env([writer]), async () => sse([
    frame({ type: 'response.output_item.done', item: { type: 'reasoning', summary: [{ type: 'summary_text', text: 'Only snapshot.' }] } }),
    frame({ type: 'response.output_text.delta', delta: 'Final.' }),
    frame({ type: 'response.completed', response: { status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Final.' }] }] } }),
  ]));
  await snapshotGateway.run({ modelId: 'writer', prompt: 'Hi', onEvent: e => snapshotEvents.push(e) });
  assert.deepEqual(snapshotEvents.filter(e => e.type === 'reasoning.summary').map(e => e.text), ['Only snapshot.']);
});

test('direct API-key claude-fable-5-2 resolves to max_tokens 128000 by default and respects explicit overrides', async () => {
  const requests = [];
  const gateway = createGateway({
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_GATEWAY_KEY_CLAUDE: 'claude-key',
    SPECMARK_MODELS: JSON.stringify([{
      id: 'claude-fable-5-2',
      upstreamModel: 'claude-fable-5-2',
      label: 'Claude Fable 5.2',
      provider: 'Anthropic',
      protocol: 'anthropic-messages',
      route: '/direct/claude/v1',
      credential: 'CLAUDE',
      directApiKey: true,
    }]),
  }, async (url, init) => {
    requests.push(JSON.parse(init.body));
    return json({
      type: 'message',
      model: 'claude-fable-5-2',
      content: [{ type: 'text', text: 'Fable answer.' }],
      usage: { input_tokens: 100, output_tokens: 20 },
    });
  });

  const defaultRun = await gateway.run({ modelId: 'claude-fable-5-2', prompt: 'Hi', settings: { stream: false } });
  assert.equal(requests[0].max_tokens, 128000);
  assert.equal(defaultRun.metrics.models[0].effectiveSettings.maxTokens, 128000);

  const overrideRun = await gateway.run({ modelId: 'claude-fable-5-2', prompt: 'Hi', settings: { stream: false, maxTokens: 4096 } });
  assert.equal(requests[1].max_tokens, 4096);
  assert.equal(overrideRun.metrics.models[0].effectiveSettings.maxTokens, 4096);
});

test('preserves stopReason and sets truncated: true on token-limit truncation across all protocols', async () => {
  const claude = {
    id: 'claude-trunc', protocol: 'anthropic-messages', route: '/gateway/claude-trunc/v1',
    upstreamModel: 'claude-opus-5-5', credential: 'REVIEWER',
  };
  const openai = {
    id: 'openai-trunc', protocol: 'responses', route: '/gateway/openai-trunc/v1',
    upstreamModel: 'gpt-6.2-sol',
  };
  const chat = {
    id: 'chat-trunc', protocol: 'chat-completions', route: '/gateway/chat-trunc/v1',
    upstreamModel: 'grok-4',
  };
  const gemini = {
    id: 'gemini-trunc', protocol: 'gemini-generate-content', route: '/gateway/gemini-trunc/v1beta',
    upstreamModel: 'gemini-4-neon',
  };
  const gateway = createGateway(env([claude, openai, chat, gemini]), async url => {
    const href = String(url);
    if (href.includes('/claude-trunc/')) {
      return sse([
        frame({ type: 'message_start', message: { model: 'claude-opus-5-5', usage: { input_tokens: 20, output_tokens: 1 } } }),
        frame({ type: 'content_block_delta', delta: { type: 'text_delta', text: '<!doctype html><html><body>cut off' } }),
        frame({ type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 64000 } }),
        frame({}, 'message_stop'),
      ], 'text/event-stream');
    }
    if (href.includes('/openai-trunc/')) {
      return sse([
        frame({ type: 'response.output_text.delta', delta: 'Partial responses output' }),
        frame({
          type: 'response.incomplete',
          response: {
            status: 'incomplete',
            incomplete_details: { reason: 'max_output_tokens' },
            usage: { input_tokens: 30, output_tokens: 32000, total_tokens: 32030 },
          },
        }),
      ]);
    }
    if (href.includes('/chat-trunc/')) {
      return sse([
        frame({ choices: [{ delta: { content: 'Partial chat output' }, finish_reason: 'length' }] }),
        'data: [DONE]\r\n\r\n',
      ], 'text/event-stream');
    }
    return sse([
      frame({
        candidates: [{ content: { parts: [{ text: 'Partial gemini output' }] }, finishReason: 'MAX_TOKENS' }],
        usageMetadata: { promptTokenCount: 15, candidatesTokenCount: 16000, totalTokenCount: 16015 },
      }),
    ], 'text/event-stream');
  });

  const claudeRun = await gateway.run({ modelId: 'claude-trunc', prompt: 'Build HTML' });
  assert.equal(claudeRun.stopReason, 'max_tokens');
  assert.equal(claudeRun.truncated, true);
  assert.equal(claudeRun.metrics.stopReason, 'max_tokens');
  assert.equal(claudeRun.metrics.truncated, true);
  assert.equal(claudeRun.metrics.models[0].stopReason, 'max_tokens');
  assert.equal(claudeRun.metrics.models[0].truncated, true);

  const openaiRun = await gateway.run({ modelId: 'openai-trunc', prompt: 'Build HTML' });
  assert.equal(openaiRun.stopReason, 'max_output_tokens');
  assert.equal(openaiRun.truncated, true);
  assert.equal(openaiRun.metrics.truncated, true);

  const chatRun = await gateway.run({ modelId: 'chat-trunc', prompt: 'Build HTML' });
  assert.equal(chatRun.stopReason, 'length');
  assert.equal(chatRun.truncated, true);
  assert.equal(chatRun.metrics.truncated, true);

  const geminiRun = await gateway.run({ modelId: 'gemini-trunc', prompt: 'Build HTML' });
  assert.equal(geminiRun.stopReason, 'MAX_TOKENS');
  assert.equal(geminiRun.truncated, true);
  assert.equal(geminiRun.metrics.truncated, true);
});

test('Anthropic messages emits live thinkingActive frames and throttled thinking.active heartbeats', async () => {
  assert.deepEqual(
    messages.frame({ type: 'content_block_start', content_block: { type: 'thinking', thinking: '' } }),
    { thinkingActive: true },
  );
  assert.deepEqual(
    messages.frame({ type: 'content_block_start', content_block: { type: 'redacted_thinking', data: 'opaque' } }),
    { thinkingActive: true },
  );
  assert.deepEqual(
    messages.frame({ type: 'content_block_delta', delta: { type: 'signature_delta', signature: 'sig-1' } }),
    { thinkingActive: true },
  );

  const claudeSilent = {
    id: 'claude-silent', protocol: 'anthropic-messages', route: '/gateway/claude-silent/v1',
    upstreamModel: 'claude-opus-5-6', credential: 'REVIEWER',
  };
  const gateway = createGateway(env([claudeSilent]), async () => sse([
    frame({ type: 'message_start', message: { model: 'claude-opus-5-6', usage: { input_tokens: 20, output_tokens: 1 } } }),
    frame({ type: 'content_block_start', content_block: { type: 'redacted_thinking', data: 'opaque' } }),
    frame({ type: 'content_block_delta', delta: { type: 'signature_delta', signature: 'sig-1' } }),
    frame({ type: 'content_block_delta', delta: { type: 'signature_delta', signature: 'sig-2' } }),
    frame({ type: 'content_block_start', content_block: { type: 'text', text: '' } }),
    frame({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Done.' } }),
    frame({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 8 } }),
    frame({}, 'message_stop'),
  ], 'text/event-stream'));

  const events = [];
  const result = await gateway.run({ modelId: 'claude-silent', prompt: 'Think', onEvent: e => events.push(e) });
  assert.equal(result.output, 'Done.');
  const heartbeats = events.filter(e => e.type === 'thinking.active');
  // Emits immediately on first thinking frame and throttles rapid consecutive frames.
  assert.equal(heartbeats.length, 1);
  assert.equal(heartbeats[0].phase, 'thinking');
});
