import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createGateway } from '../server/gateway.js';
import { buildAgyCliEnv } from '../server/providers/cli-agy.js';
import { buildClaudeCliEnv } from '../server/providers/cli-claude.js';
import { buildCodexCliArgs, buildCodexCliEnv } from '../server/providers/cli-codex.js';

async function createMockBin(dir, name, scriptBody) {
  const filePath = join(dir, name);
  await writeFile(filePath, `#!${process.execPath}\n${scriptBody}\n`, 'utf8');
  await chmod(filePath, 0o755);
  return filePath;
}

test('gateway.js contains no spoofed defaultClaudeInstructions prompt', async () => {
  const source = await readFile(new URL('../server/gateway.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /defaultClaudeInstructions/);
  assert.doesNotMatch(source, /You are Claude Code, Anthropic's official CLI for Claude\./);
});

test('guardrail refuses raw HTTP protocols on OAuth-backed claude, gemini, and codex lanes with INVALID_SETTINGS', async () => {
  let fetchCalls = 0;
  const fetchSpy = async () => {
    fetchCalls += 1;
    throw new Error('HTTP fetch must not be called for blocked OAuth lanes');
  };

  const models = [
    {
      id: 'oauth-claude',
      provider: 'Anthropic',
      protocol: 'anthropic-messages',
      route: '/gateway/specmark-claude/v1',
      upstreamModel: 'claude-opus-5-5',
      credential: 'CLAUDE',
      maxTokens: 2048,
    },
    {
      id: 'oauth-gemini',
      provider: 'Google',
      protocol: 'gemini-generate-content',
      route: '/gateway/specmark-gemini/v1beta',
      upstreamModel: 'gemini-4-neon',
      credential: 'GEMINI',
    },
    {
      id: 'oauth-codex',
      provider: 'OpenAI',
      protocol: 'responses',
      route: '/gateway/specmark-codex/v1',
      upstreamModel: 'gpt-6.2-sol',
      credential: 'CODEX',
    },
    {
      id: 'oauth-codex-chat',
      provider: 'OpenAI',
      protocol: 'chat-completions',
      route: '/gateway/specmark-codex/v1',
      upstreamModel: 'gpt-6.2-sol',
      credential: 'CODEX',
    },
  ];

  const gateway = createGateway({
    PATH: process.env.PATH,
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_GATEWAY_KEY_CLAUDE: 'claude-key',
    SPECMARK_GATEWAY_KEY_GEMINI: 'gemini-key',
    SPECMARK_GATEWAY_KEY_CODEX: 'codex-key',
    SPECMARK_MODELS: JSON.stringify(models),
  }, fetchSpy);

  await assert.rejects(
    gateway.run({ modelId: 'oauth-claude', prompt: 'Hello' }),
    error => error.code === 'INVALID_SETTINGS' && /claude-cli/.test(error.message),
  );
  await assert.rejects(
    gateway.run({ modelId: 'oauth-gemini', prompt: 'Hello' }),
    error => error.code === 'INVALID_SETTINGS' && /agy-cli/.test(error.message),
  );
  await assert.rejects(
    gateway.run({ modelId: 'oauth-codex', prompt: 'Hello' }),
    error => error.code === 'INVALID_SETTINGS' && /codex-cli/.test(error.message),
  );
  await assert.rejects(
    gateway.run({ modelId: 'oauth-codex-chat', prompt: 'Hello' }),
    error => error.code === 'INVALID_SETTINGS' && /codex-cli/.test(error.message),
  );
  assert.equal(fetchCalls, 0);
});

test('allows genuine direct API-key HTTP endpoints on non-OAuth routes and non-OAuth local chat-completions lanes', async () => {
  const seenUrls = [];
  const gateway = createGateway({
    SPECMARK_GATEWAY_URL: 'https://api.example',
    SPECMARK_GATEWAY_PROJECT: 'ExampleOrg/Bench',
    SPECMARK_GATEWAY_KEY_CLAUDE: 'direct-anthropic-key',
    SPECMARK_GATEWAY_KEY_GROK: 'direct-xai-key',
    SPECMARK_GATEWAY_KEY_LOCALLLM: 'local-key',
    SPECMARK_ALLOW_DIRECT_API_KEY_PROVIDERS: 'grok',
    SPECMARK_MODELS: JSON.stringify([
      {
        id: 'direct-claude',
        provider: 'Anthropic',
        protocol: 'anthropic-messages',
        route: '/direct/claude/v1',
        upstreamModel: 'claude-sonnet-5-5',
        credential: 'CLAUDE',
        directApiKey: true,
        maxTokens: 1024,
      },
      {
        id: 'direct-grok',
        provider: 'xAI',
        protocol: 'chat-completions',
        route: '/direct/grok/v1',
        upstreamModel: 'grok-4-reasoning',
        credential: 'GROK',
      },
      {
        id: 'local-chat',
        provider: 'LocalLLM',
        protocol: 'chat-completions',
        route: '/gateway/specmark-localllm/v1',
        upstreamModel: 'local-model',
        credential: 'LOCALLLM',
      },
    ]),
  }, async url => {
    seenUrls.push(new URL(url).pathname);
    if (seenUrls.at(-1).endsWith('/messages')) {
      return Response.json({
        type: 'message',
        model: 'claude-sonnet-5-5',
        content: [{ type: 'text', text: 'Direct API ok' }],
        usage: { input_tokens: 10, output_tokens: 5 },
      });
    }
    if (seenUrls.at(-1).startsWith('/direct/grok/')) {
      return Response.json({
        model: 'grok-4-reasoning',
        choices: [{ message: { content: 'Direct Grok ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 6, completion_tokens: 3 },
      });
    }
    return Response.json({
      model: 'local-model',
      choices: [{ message: { content: 'Local HTTP ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 8, completion_tokens: 4 },
    });
  });

  const claudeRes = await gateway.run({ modelId: 'direct-claude', prompt: 'Ping', settings: { stream: false } });
  const grokRes = await gateway.run({ modelId: 'direct-grok', prompt: 'Ping', settings: { stream: false } });
  const localRes = await gateway.run({ modelId: 'local-chat', prompt: 'Ping', settings: { stream: false } });
  assert.equal(claudeRes.output, 'Direct API ok');
  assert.equal(grokRes.output, 'Direct Grok ok');
  assert.equal(localRes.output, 'Local HTTP ok');
  assert.deepEqual(seenUrls, [
    '/direct/claude/v1/messages',
    '/direct/grok/v1/chat/completions',
    '/gateway/specmark-localllm/v1/chat/completions',
  ]);
});

test('direct API-key flags and env opt-ins fail closed with INVALID_SETTINGS on OAuth gateway routes', async () => {
  let fetchCalls = 0;
  const fetchSpy = async () => {
    fetchCalls += 1;
    throw new Error('HTTP fetch must never be called on OAuth gateway routes');
  };

  const models = [
    {
      id: 'bypass-claude-specmark',
      provider: 'Anthropic',
      protocol: 'anthropic-messages',
      route: '/gateway/specmark-claude/v1',
      upstreamModel: 'claude-opus-5-5',
      credential: 'CLAUDE',
      directApiKey: true,
      authMode: 'api-key',
      maxTokens: 2048,
    },
    {
      id: 'bypass-claude-plain',
      provider: 'Custom',
      protocol: 'anthropic-messages',
      route: '/gateway/claude/v1',
      upstreamModel: 'claude-opus-5-5',
      credential: 'CUSTOM',
      directApiKey: true,
      maxTokens: 2048,
    },
    {
      id: 'bypass-codex',
      provider: 'OpenAI',
      protocol: 'responses',
      route: '/gateway/specmark-codex/v1',
      upstreamModel: 'gpt-6.2-sol',
      credential: 'CODEX',
      directApiKey: true,
    },
    {
      id: 'bypass-gemini',
      provider: 'Google',
      protocol: 'gemini-generate-content',
      route: '/gateway/specmark-gemini/v1beta',
      upstreamModel: 'gemini-4-neon',
      credential: 'GEMINI',
      directApiKey: true,
    },
    {
      id: 'bypass-grok',
      provider: 'xAI',
      protocol: 'chat-completions',
      route: '/gateway/specmark-grok/xai/v1',
      upstreamModel: 'grok-4-reasoning',
      credential: 'GROK',
      directApiKey: true,
      authMode: 'api-key',
    },
    {
      id: 'bypass-grokbuild',
      provider: 'Grok',
      protocol: 'chat-completions',
      route: '/gateway/specmark-grokbuild/v1',
      upstreamModel: 'cursor-grok-build',
      credential: 'GROKBUILD',
      directApiKey: true,
    },
    {
      id: 'bypass-kimi',
      provider: 'Kimi',
      protocol: 'chat-completions',
      route: '/gateway/specmark-kimi/v1',
      upstreamModel: 'kimi-k2',
      credential: 'KIMI',
      directApiKey: true,
      authMode: 'api-key',
    },
  ];

  const gateway = createGateway({
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_DIRECT_API_KEY_CLAUDE: '1',
    SPECMARK_DIRECT_API_KEY_CODEX: '1',
    SPECMARK_DIRECT_API_KEY_GEMINI: '1',
    SPECMARK_DIRECT_API_KEY_GROK: '1',
    SPECMARK_DIRECT_API_KEY_GROKBUILD: '1',
    SPECMARK_DIRECT_API_KEY_KIMI: '1',
    SPECMARK_ALLOW_DIRECT_API_KEY_PROVIDERS: '*',
    SPECMARK_GATEWAY_KEY_CLAUDE: 'claude-key',
    SPECMARK_GATEWAY_KEY_CODEX: 'codex-key',
    SPECMARK_GATEWAY_KEY_GEMINI: 'gemini-key',
    SPECMARK_GATEWAY_KEY_GROK: 'grok-key',
    SPECMARK_GATEWAY_KEY_GROKBUILD: 'grokbuild-key',
    SPECMARK_GATEWAY_KEY_KIMI: 'kimi-key',
    SPECMARK_GATEWAY_KEY_CUSTOM: 'custom-key',
    SPECMARK_MODELS: JSON.stringify(models),
  }, fetchSpy);

  for (const model of models) {
    await assert.rejects(
      gateway.run({ modelId: model.id, prompt: 'Hello', settings: { stream: false } }),
      error => error.code === 'INVALID_SETTINGS',
      `Expected INVALID_SETTINGS for ${model.id}`,
    );
  }
  assert.equal(fetchCalls, 0);
});

test('blocks kimi and moonshot OAuth lanes by credential, route, and provider alias with zero fetch calls', async () => {
  let fetchCalls = 0;
  const fetchSpy = async () => {
    fetchCalls += 1;
    throw new Error('HTTP fetch must not be called for Kimi/Moonshot OAuth lanes');
  };

  const models = [
    {
      id: 'kimi-by-route',
      provider: 'Custom',
      protocol: 'chat-completions',
      route: '/gateway/specmark-kimi/v1',
      upstreamModel: 'kimi-k2',
      credential: 'CUSTOM',
    },
    {
      id: 'kimi-by-credential',
      provider: 'Custom',
      protocol: 'chat-completions',
      route: '/gateway/custom/v1',
      upstreamModel: 'kimi-k2',
      credential: 'KIMI',
    },
    {
      id: 'kimi-by-provider',
      provider: 'Kimi',
      protocol: 'chat-completions',
      route: '/gateway/custom/v1',
      upstreamModel: 'kimi-k2',
      credential: 'CUSTOM',
    },
    {
      id: 'moonshot-by-provider',
      provider: 'Moonshot AI',
      protocol: 'chat-completions',
      route: '/gateway/custom/v1',
      upstreamModel: 'kimi-k2',
      credential: 'CUSTOM',
    },
    {
      id: 'moonshot-by-route',
      provider: 'Custom',
      protocol: 'chat-completions',
      route: '/gateway/moonshot/v1',
      upstreamModel: 'kimi-k2',
      credential: 'CUSTOM',
      directApiKey: true,
    },
  ];

  const gateway = createGateway({
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_GATEWAY_KEY_KIMI: 'kimi-key',
    SPECMARK_GATEWAY_KEY_CUSTOM: 'custom-key',
    SPECMARK_MODELS: JSON.stringify(models),
  }, fetchSpy);

  for (const model of models) {
    await assert.rejects(
      gateway.run({ modelId: model.id, prompt: 'Hello', settings: { stream: false } }),
      error => error.code === 'INVALID_SETTINGS' && /OAuth-backed "kimi" lane/.test(error.message),
      `Expected INVALID_SETTINGS for ${model.id}`,
    );
  }
  assert.equal(fetchCalls, 0);
});

test('listModels and run make zero HTTP fetches for CLI-backed claude, gemini, and codex lanes', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'specmark-cli-zero-http-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const mockClaude = await createMockBin(dir, 'mock-claude', `
    console.log(JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-opus-5-5' }));
    console.log(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Claude CLI zero-http' } } }));
    console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Claude CLI zero-http', usage: { input_tokens: 10, output_tokens: 4 }, total_cost_usd: 0.001 }));
  `);
  const mockAgy = await createMockBin(dir, 'mock-agy', `
    console.log(JSON.stringify({ type: 'init', model: 'gemini-4-neon' }));
    console.log(JSON.stringify({ type: 'text_delta', delta: 'Agy CLI zero-http' }));
    console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Agy CLI zero-http', usage: { input_tokens: 10, output_tokens: 4 } }));
  `);
  const mockCodex = await createMockBin(dir, 'mock-codex', `
    console.log(JSON.stringify({ type: 'thread.started', model: 'gpt-6.2-sol' }));
    console.log(JSON.stringify({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'Codex CLI zero-http' } }));
    console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 4 } }));
  `);

  let fetchCalls = 0;
  const gateway = createGateway({
    PATH: process.env.PATH,
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_GATEWAY_KEY_CLAUDE: 'claude-key',
    SPECMARK_GATEWAY_KEY_GEMINI: 'gemini-key',
    SPECMARK_GATEWAY_KEY_CODEX: 'codex-key',
    SPECMARK_CLAUDE_BIN: mockClaude,
    SPECMARK_AGY_BIN: mockAgy,
    SPECMARK_CODEX_BIN: mockCodex,
  }, async () => {
    fetchCalls += 1;
    throw new Error('Zero HTTP fetches allowed for CLI-backed claude/gemini/codex lanes');
  });

  const listed = await gateway.listModels({ force: true });
  assert.equal(listed.configured, true);
  assert.equal(fetchCalls, 0);

  const ids = listed.models.map(m => m.id);
  assert.ok(ids.includes('claude-opus-5-5'));
  assert.ok(ids.includes('gemini-4-neon'));
  assert.ok(ids.includes('gpt-6.2-sol'));

  const [cRes, gRes, xRes] = await Promise.all([
    gateway.run({ modelId: 'claude-opus-5-5', prompt: 'Hi' }),
    gateway.run({ modelId: 'gemini-4-neon', prompt: 'Hi' }),
    gateway.run({ modelId: 'gpt-6.2-sol', prompt: 'Hi' }),
  ]);

  assert.equal(cRes.output, 'Claude CLI zero-http');
  assert.equal(gRes.output, 'Agy CLI zero-http');
  assert.equal(xRes.output, 'Codex CLI zero-http');
  assert.equal(fetchCalls, 0);
});

test('sanitizes child environments and strips proxy vars, unrelated secrets, and agy gateway vars', () => {
  const dirtyEnv = {
    PATH: '/usr/bin:/bin',
    HOME: '/home/tester',
    HTTP_PROXY: 'http://proxy.invalid:8080',
    HTTPS_PROXY: 'http://proxy.invalid:8080',
    ALL_PROXY: 'socks5://proxy.invalid:1080',
    http_proxy: 'http://proxy.invalid:8080',
    https_proxy: 'http://proxy.invalid:8080',
    all_proxy: 'socks5://proxy.invalid:1080',
    DATABASE_URL: 'postgres://secret@db.invalid/specmark',
    AWS_SECRET_ACCESS_KEY: 'super-secret-aws',
    SPECMARK_GATEWAY_KEY_CLAUDE: 'claude-gw-token',
    SPECMARK_GATEWAY_KEY_CODEX: 'codex-gw-token',
    SPECMARK_GATEWAY_KEY_GEMINI: 'gemini-gw-token',
    ANTHROPIC_BASE_URL: 'https://anthropic-endpoint.example',
    CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: '1',
    OPENAI_BASE_URL: 'https://openai-endpoint.example',
    CODEX_HOME: '/var/run/codex',
    AGY_LLM_GATEWAY_URL: 'https://gateway.invalid/v1',
    AGY_ACP_ENABLE_GATEWAY_AUTH: 'true',
    AGY_HOME: '/var/run/agy',
  };

  const claudeEnv = buildClaudeCliEnv(dirtyEnv);
  assert.equal(claudeEnv.ANTHROPIC_BASE_URL, 'https://anthropic-endpoint.example');
  assert.equal(claudeEnv.ANTHROPIC_AUTH_TOKEN, 'claude-gw-token');
  assert.equal(claudeEnv.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY, '1');
  assert.ok(claudeEnv.CLAUDE_CONFIG_DIR.includes('specmark-claude-config'));
  assert.equal(claudeEnv.HTTP_PROXY, undefined);
  assert.equal(claudeEnv.HTTPS_PROXY, undefined);
  assert.equal(claudeEnv.ALL_PROXY, undefined);
  assert.equal(claudeEnv.http_proxy, undefined);
  assert.equal(claudeEnv.DATABASE_URL, undefined);
  assert.equal(claudeEnv.AWS_SECRET_ACCESS_KEY, undefined);
  assert.equal(claudeEnv.SPECMARK_GATEWAY_KEY_CLAUDE, undefined);

  const codexEnv = buildCodexCliEnv(dirtyEnv);
  assert.equal(codexEnv.OPENAI_BASE_URL, 'https://openai-endpoint.example');
  assert.equal(codexEnv.OPENAI_API_KEY, 'codex-gw-token');
  assert.equal(codexEnv.CODEX_HOME, '/var/run/codex');
  assert.equal(codexEnv.HTTP_PROXY, undefined);
  assert.equal(codexEnv.DATABASE_URL, undefined);
  assert.equal(codexEnv.SPECMARK_GATEWAY_KEY_CODEX, undefined);

  const codexNativeEnv = buildCodexCliEnv({
    PATH: '/usr/bin:/bin',
    CODEX_HOME: '/var/run/codex',
    SPECMARK_GATEWAY_KEY_CODEX: 'codex-gw-token',
  });
  assert.equal(codexNativeEnv.OPENAI_API_KEY, undefined);
  assert.equal(codexNativeEnv.CODEX_HOME, '/var/run/codex');

  const claudeNativeEnv = buildClaudeCliEnv({
    PATH: '/usr/bin:/bin',
    SPECMARK_GATEWAY_KEY_CLAUDE: 'claude-gw-token',
  });
  assert.equal(claudeNativeEnv.ANTHROPIC_AUTH_TOKEN, undefined);

  const codexArgs = buildCodexCliArgs('gpt-6.2-sol', { effort: 'high', nativeMode: { serviceTier: 'fast' } });
  assert.ok(!codexArgs.some(arg => arg.includes('service_tier')));

  const agyEnv = buildAgyCliEnv(dirtyEnv);
  assert.equal(agyEnv.AGY_HOME, '/var/run/agy');
  assert.equal(agyEnv.AGY_LLM_GATEWAY_URL, undefined);
  assert.equal(agyEnv.AGY_ACP_ENABLE_GATEWAY_AUTH, undefined);
  assert.equal(agyEnv.HTTP_PROXY, undefined);
  assert.equal(agyEnv.HTTPS_PROXY, undefined);
  assert.equal(agyEnv.ALL_PROXY, undefined);
  assert.equal(agyEnv.https_proxy, undefined);
  assert.equal(agyEnv.DATABASE_URL, undefined);
  assert.equal(agyEnv.SPECMARK_GATEWAY_KEY_GEMINI, undefined);
});

test('cli-claude, cli-agy, and cli-codex stream reasoning, text deltas, usage, cost, and exact CLI flags', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'specmark-cli-adapters-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const mockClaude = await createMockBin(dir, 'claude-mock', `
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const stdin = Buffer.concat(chunks).toString('utf8');
    const args = process.argv.slice(2);
    if (!args.includes('-p') || !args.includes('stream-json') || !args.includes('--verbose') || !args.includes('--include-partial-messages') || !args.includes('--tools')) {
      console.error('Bad args: ' + JSON.stringify(args));
      process.exit(2);
    }
    const toolsIdx = args.indexOf('--tools');
    if (args[toolsIdx + 1] !== '') {
      console.error('Expected empty --tools');
      process.exit(3);
    }
    console.log(JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-opus-5-6' }));
    console.log(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'thinking', thinking: '' } } }));
    console.log(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'Claude thinking...' } } }));
    console.log(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello ' } } }));
    console.log(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: stdin } } }));
    console.log(JSON.stringify({ type: 'stream_event', event: { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 12 } } }));
    console.log(JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'Hello ' + stdin,
      stop_reason: 'end_turn',
      total_cost_usd: 0.0042,
      usage: { input_tokens: 20, cache_read_input_tokens: 5, cache_creation_input_tokens: 3, output_tokens: 12 },
    }));
  `);

  const mockAgy = await createMockBin(dir, 'agy-mock', `
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const stdin = Buffer.concat(chunks).toString('utf8');
    const args = process.argv.slice(2);
    if (!args.includes('-p') || !args.includes('stream-json') || !args.includes('--disable-slash-commands')) {
      console.error('Bad agy args: ' + JSON.stringify(args));
      process.exit(2);
    }
    if (process.env.AGY_LLM_GATEWAY_URL || process.env.AGY_ACP_ENABLE_GATEWAY_AUTH || process.env.HTTP_PROXY) {
      console.error('Forbidden env var leaked to agy');
      process.exit(4);
    }
    console.log(JSON.stringify({ type: 'init', model: 'gemini-4-neon' }));
    console.log(JSON.stringify({ type: 'thinking_delta', delta: 'Agy thought' }));
    console.log(JSON.stringify({ type: 'text_delta', delta: 'Gemini: ' }));
    console.log(JSON.stringify({ type: 'text_delta', delta: stdin }));
    console.log(JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      model: 'gemini-4-neon',
      stop_reason: 'STOP',
      usage: { input_tokens: 100000, cached_input_tokens: 20000, output_tokens: 10000, reasoning_tokens: 2000 },
    }));
  `);

  const mockCodex = await createMockBin(dir, 'codex-mock', `
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const stdin = Buffer.concat(chunks).toString('utf8');
    const args = process.argv.slice(2);
    if (args[0] !== 'exec' || !args.includes('--json') || !args.includes('--sandbox') || !args.includes('read-only') || args.at(-1) !== '-') {
      console.error('Bad codex args: ' + JSON.stringify(args));
      process.exit(2);
    }
    if (!args.includes('model_reasoning_effort=high')) {
      console.error('Missing effort config: ' + JSON.stringify(args));
      process.exit(3);
    }
    console.log(JSON.stringify({ type: 'thread.started', model: 'gpt-6.2-sol' }));
    console.log(JSON.stringify({ type: 'turn.started' }));
    console.log(JSON.stringify({ type: 'item.updated', item: { id: 'r1', type: 'reasoning', text: 'Codex step 1.' } }));
    console.log(JSON.stringify({ type: 'item.completed', item: { id: 'r1', type: 'reasoning', text: 'Codex step 1. Step 2.' } }));
    console.log(JSON.stringify({ type: 'item.updated', item: { id: 'm1', type: 'agent_message', text: 'Codex: ' } }));
    console.log(JSON.stringify({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'Codex: ' + stdin } }));
    console.log(JSON.stringify({
      type: 'turn.completed',
      model: 'gpt-6.2-sol',
      usage: { input_tokens: 50000, cached_input_tokens: 10000, output_tokens: 5000, reasoning_output_tokens: 1000 },
    }));
  `);

  const gateway = createGateway({
    PATH: process.env.PATH,
    SPECMARK_CLAUDE_BIN: mockClaude,
    SPECMARK_AGY_BIN: mockAgy,
    SPECMARK_CODEX_BIN: mockCodex,
    AGY_LLM_GATEWAY_URL: 'https://forbidden.invalid',
    AGY_ACP_ENABLE_GATEWAY_AUTH: '1',
    HTTP_PROXY: 'http://proxy.invalid:8080',
    SPECMARK_MODELS: JSON.stringify([
      { id: 'c1', upstreamModel: 'claude-opus-5-6', provider: 'Anthropic', protocol: 'claude-cli', efforts: ['low', 'high'] },
      { id: 'g1', upstreamModel: 'gemini-4-neon', provider: 'Google', protocol: 'agy-cli', efforts: ['low', 'high'] },
      { id: 'x1', upstreamModel: 'gpt-6.2-sol', provider: 'OpenAI', protocol: 'codex-cli', efforts: ['low', 'high'] },
    ]),
  }, null);

  assert.equal(gateway.configured, true);

  const claudeEvents = [];
  const claudeResult = await gateway.run({
    modelId: 'c1',
    prompt: 'world',
    settings: { effort: 'high' },
    onEvent: e => claudeEvents.push(e),
  });
  assert.equal(claudeResult.output, 'Hello world');
  assert.equal(claudeResult.metrics.inputTokens, 28);
  assert.equal(claudeResult.metrics.outputTokens, 12);
  assert.equal(claudeResult.metrics.costUsd, 0.0042);
  assert.equal(claudeResult.metrics.costBasis, 'gateway_reported');
  assert.equal(claudeResult.stopReason, 'end_turn');
  assert.deepEqual(claudeEvents.filter(e => e.type === 'reasoning.summary').map(e => e.text), ['Claude thinking...']);
  assert.ok(claudeEvents.some(e => e.type === 'thinking.active'));
  assert.deepEqual(claudeEvents.filter(e => e.type === 'output.delta').map(e => e.text), ['Hello ', 'world']);

  const agyEvents = [];
  const agyResult = await gateway.run({
    modelId: 'g1',
    prompt: 'bench',
    settings: { effort: 'high' },
    onEvent: e => agyEvents.push(e),
  });
  assert.equal(agyResult.output, 'Gemini: bench');
  assert.equal(agyResult.metrics.inputTokens, 100000);
  assert.equal(agyResult.metrics.cacheReadTokens, 20000);
  assert.equal(agyResult.metrics.outputTokens, 10000);
  assert.equal(agyResult.metrics.reasoningTokens, 2000);
  assert.equal(agyResult.metrics.costBasis, 'tariff_estimate');
  assert.equal(agyResult.metrics.costUsd, 0.393);
  assert.deepEqual(agyEvents.filter(e => e.type === 'reasoning.summary').map(e => e.text), ['Agy thought']);
  assert.deepEqual(agyEvents.filter(e => e.type === 'output.delta').map(e => e.text), ['Gemini: ', 'bench']);

  const codexEvents = [];
  const codexResult = await gateway.run({
    modelId: 'x1',
    prompt: 'task',
    settings: { effort: 'high' },
    onEvent: e => codexEvents.push(e),
  });
  assert.equal(codexResult.output, 'Codex: task');
  assert.equal(codexResult.metrics.inputTokens, 50000);
  assert.equal(codexResult.metrics.cacheReadTokens, 10000);
  assert.equal(codexResult.metrics.outputTokens, 5000);
  assert.equal(codexResult.metrics.reasoningTokens, 1000);
  assert.deepEqual(codexEvents.filter(e => e.type === 'reasoning.summary').map(e => e.text), ['Codex step 1.', ' Step 2.']);
  assert.deepEqual(codexEvents.filter(e => e.type === 'output.delta').map(e => e.text), ['Codex: ', 'task']);
});

test('CLI adapters propagate rate-limit errors, missing binary errors, and clean AbortSignal cancellation', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'specmark-cli-errors-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const rateLimitBin = await createMockBin(dir, 'rate-limit-cli', `
    console.error('Error: HTTP 429 Too Many Requests');
    process.exit(1);
  `);

  const slowBin = await createMockBin(dir, 'slow-cli', `
    console.log(JSON.stringify({ type: 'init', model: 'gemini-4-neon' }));
    console.log(JSON.stringify({ type: 'thinking_delta', delta: 'Still working...' }));
    setInterval(() => {}, 1000);
  `);

  const gateway = createGateway({
    PATH: process.env.PATH,
    SPECMARK_CLAUDE_BIN: rateLimitBin,
    SPECMARK_AGY_BIN: slowBin,
    SPECMARK_CODEX_BIN: join(dir, 'nonexistent-codex-binary'),
    SPECMARK_MODELS: JSON.stringify([
      { id: 'rl', upstreamModel: 'claude-opus-5-5', provider: 'Anthropic', protocol: 'claude-cli' },
      { id: 'slow', upstreamModel: 'gemini-4-neon', provider: 'Google', protocol: 'agy-cli' },
      { id: 'missing', upstreamModel: 'gpt-6.2-sol', provider: 'OpenAI', protocol: 'codex-cli' },
    ]),
  }, null);

  await assert.rejects(
    gateway.run({ modelId: 'rl', prompt: 'Hi' }),
    error => error.code === 'UPSTREAM_ERROR' && error.failureKind === 'rate_limited' && error.retryable === true,
  );

  await assert.rejects(
    gateway.run({ modelId: 'missing', prompt: 'Hi' }),
    error => error.code === 'UPSTREAM_UNAVAILABLE',
  );

  const controller = new AbortController();
  const events = [];
  const runPromise = gateway.run({
    modelId: 'slow',
    prompt: 'Hi',
    signal: controller.signal,
    onEvent: e => {
      events.push(e);
      if (e.type === 'reasoning.summary') controller.abort();
    },
  });

  await assert.rejects(runPromise, error => error.code === 'CANCELLED');
  assert.ok(events.some(e => e.type === 'reasoning.summary'));
});
