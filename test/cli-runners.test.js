import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { GatewayClientError } from '@ergondev/agent-gateway';
import { createGateway } from '../server/gateway.js';
import { mapGatewayClientError, mapGatewayStreamEvent, mapGatewayUsage } from '../server/providers/agent-gateway.js';
import { buildAgyCliEnv, cliAgy } from '../server/providers/cli-agy.js';
import { buildClaudeCliEnv, buildClaudeQueryOptions } from '../server/providers/cli-claude.js';
import { buildCodexCliEnv, buildCodexSdkOptions } from '../server/providers/cli-codex.js';

async function createMockBin(dir, name, scriptBody) {
  const filePath = join(dir, name);
  await writeFile(filePath, `#!${process.execPath}\n${scriptBody}\n`, 'utf8');
  await chmod(filePath, 0o755);
  return filePath;
}

function makeAsyncIterable(items, { onInterrupt, onClose } = {}) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const item of items) {
        yield item;
      }
    },
    interrupt: onInterrupt,
    close: onClose,
  };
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

test('listModels and run make zero HTTP fetches for SDK/CLI-backed claude, gemini, and codex lanes', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'specmark-cli-zero-http-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const mockAgy = await createMockBin(dir, 'mock-agy', `
    console.log(JSON.stringify({ type: 'text_delta', delta: 'Agy CLI zero-http' }));
    console.log(JSON.stringify({ type: 'result', usage: { input_tokens: 10, output_tokens: 4 } }));
  `);

  let fetchCalls = 0;
  const gateway = createGateway({
    PATH: process.env.PATH,
    SPECMARK_GATEWAY_URL: 'https://ais.example',
    SPECMARK_GATEWAY_PROJECT: 'DynacomSolutions/SpecMark',
    SPECMARK_GATEWAY_KEY_CLAUDE: 'claude-key',
    SPECMARK_GATEWAY_KEY_GEMINI: 'gemini-key',
    SPECMARK_GATEWAY_KEY_CODEX: 'codex-key',
    SPECMARK_AGY_BIN: mockAgy,
  }, async () => {
    fetchCalls += 1;
    throw new Error('Zero HTTP fetches allowed for SDK/CLI-backed claude/gemini/codex lanes');
  }, {
    claude: {
      query: () => makeAsyncIterable([
        { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Claude SDK zero-http' } } },
        { type: 'result', subtype: 'success', is_error: false, usage: { input_tokens: 10, output_tokens: 4 }, total_cost_usd: 0.001 },
      ]),
    },
    codex: {
      createCodex: () => ({
        startThread: () => ({
          runStreamed: async () => ({
            events: makeAsyncIterable([
              { type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'Codex SDK zero-http' } },
              { type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 4 } },
            ]),
          }),
        }),
      }),
    },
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

  assert.equal(cRes.output, 'Claude SDK zero-http');
  assert.equal(gRes.output, 'Agy CLI zero-http');
  assert.equal(xRes.output, 'Codex SDK zero-http');
  assert.equal(fetchCalls, 0);
});

test('sanitizes child environments, strips proxy/gateway vars, and enforces read-only SDK defaults', () => {
  const dirtyEnv = {
    PATH: '/usr/bin:/bin',
    TMPDIR: '/var/tmp/specmark-test',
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
    SPECMARK_CLAUDE_BIN: '/opt/bin/claude-custom',
    SPECMARK_CODEX_BIN: '/opt/bin/codex-custom',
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
  assert.equal(claudeEnv.CLAUDE_CONFIG_DIR, '/var/tmp/specmark-test/specmark-claude-config');
  assert.equal(claudeEnv.HOME, '/var/tmp/specmark-test');
  assert.equal(claudeEnv.HTTP_PROXY, undefined);
  assert.equal(claudeEnv.HTTPS_PROXY, undefined);
  assert.equal(claudeEnv.ALL_PROXY, undefined);
  assert.equal(claudeEnv.http_proxy, undefined);
  assert.equal(claudeEnv.DATABASE_URL, undefined);
  assert.equal(claudeEnv.AWS_SECRET_ACCESS_KEY, undefined);
  assert.equal(claudeEnv.SPECMARK_GATEWAY_KEY_CLAUDE, undefined);

  const claudeOpts = buildClaudeQueryOptions(dirtyEnv);
  assert.deepEqual(claudeOpts.tools, []);
  assert.equal(claudeOpts.permissionMode, 'dontAsk');
  assert.equal(claudeOpts.maxTurns, 1);
  assert.equal(claudeOpts.persistSession, false);
  assert.deepEqual(claudeOpts.settingSources, []);
  assert.equal(claudeOpts.cwd, '/var/tmp/specmark-test');
  assert.equal(claudeOpts.pathToClaudeCodeExecutable, '/opt/bin/claude-custom');
  assert.equal(claudeOpts.env.DATABASE_URL, undefined);

  const codexEnv = buildCodexCliEnv(dirtyEnv);
  assert.equal(codexEnv.OPENAI_BASE_URL, 'https://openai-endpoint.example');
  assert.equal(codexEnv.OPENAI_API_KEY, 'codex-gw-token');
  assert.equal(codexEnv.CODEX_HOME, '/var/run/codex');
  assert.equal(codexEnv.HOME, '/var/tmp/specmark-test');
  assert.equal(codexEnv.HTTP_PROXY, undefined);
  assert.equal(codexEnv.DATABASE_URL, undefined);
  assert.equal(codexEnv.SPECMARK_GATEWAY_KEY_CODEX, undefined);

  const { codexOptions, defaultThreadOptions } = buildCodexSdkOptions(dirtyEnv);
  assert.equal(codexOptions.baseUrl, 'https://openai-endpoint.example');
  assert.equal(codexOptions.apiKey, 'codex-gw-token');
  assert.equal(codexOptions.codexPathOverride, '/opt/bin/codex-custom');
  assert.equal(codexOptions.env.DATABASE_URL, undefined);
  assert.equal(defaultThreadOptions.sandboxMode, 'read-only');
  assert.equal(defaultThreadOptions.approvalPolicy, 'never');
  assert.equal(defaultThreadOptions.skipGitRepoCheck, true);
  assert.equal(defaultThreadOptions.networkAccessEnabled, false);
  assert.equal(defaultThreadOptions.webSearchMode, 'disabled');
  assert.equal(defaultThreadOptions.workingDirectory, '/var/tmp/specmark-test');

  const codexNativeEnv = buildCodexCliEnv({
    PATH: '/usr/bin:/bin',
    TMPDIR: '/var/tmp/specmark-native',
    SPECMARK_GATEWAY_KEY_CODEX: 'codex-gw-token',
  });
  assert.equal(codexNativeEnv.OPENAI_API_KEY, undefined);
  assert.equal(codexNativeEnv.CODEX_HOME, '/var/tmp/specmark-native/specmark-codex-home');
  assert.equal(codexNativeEnv.HOME, '/var/tmp/specmark-native');

  const claudeNativeEnv = buildClaudeCliEnv({
    PATH: '/usr/bin:/bin',
    SPECMARK_GATEWAY_KEY_CLAUDE: 'claude-gw-token',
  });
  assert.equal(claudeNativeEnv.ANTHROPIC_AUTH_TOKEN, undefined);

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

test('cli-claude, cli-codex, and cli-agy route through @ergondev/agent-gateway with streaming deltas, usage, cost, and SDK protocol aliases', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'specmark-agent-gateway-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const capturedClaudeCalls = [];
  const capturedCodexCalls = [];

  const mockAgy = await createMockBin(dir, 'agy-mock', `
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const stdin = Buffer.concat(chunks).toString('utf8');
    const args = process.argv.slice(2);
    const promptArg = args.find(arg => arg.startsWith('-p='));
    if (!promptArg || args.includes('-p') || !args.includes('stream-json') || !args.includes('--disable-slash-commands')) {
      console.error('Bad agy args: ' + JSON.stringify(args));
      process.exit(2);
    }
    if (!args.includes('--effort') || !args.includes('high') || args.includes('--thought-level') || args.includes('--max-tokens')) {
      console.error('Bad agy effort/flag args: ' + JSON.stringify(args));
      process.exit(3);
    }
    if (process.env.AGY_LLM_GATEWAY_URL || process.env.AGY_ACP_ENABLE_GATEWAY_AUTH || process.env.HTTP_PROXY) {
      console.error('Forbidden env var leaked to agy');
      process.exit(4);
    }
    console.log(JSON.stringify({ type: 'thinking_delta', delta: 'Agy thought' }));
    console.log(JSON.stringify({ type: 'text_delta', delta: 'Gemini: ' }));
    console.log(JSON.stringify({ type: 'text_delta', delta: promptArg.slice(3) }));
    console.log(JSON.stringify({
      type: 'result',
      finishReason: 'stop',
      usage: { input_tokens: 100000, cached_tokens: 20000, output_tokens: 10000, reasoning_tokens: 2000 },
    }));
  `);

  const gateway = createGateway({
    PATH: process.env.PATH,
    TMPDIR: dir,
    SPECMARK_AGY_BIN: mockAgy,
    AGY_LLM_GATEWAY_URL: 'https://forbidden.invalid',
    AGY_ACP_ENABLE_GATEWAY_AUTH: '1',
    HTTP_PROXY: 'http://proxy.invalid:8080',
    SPECMARK_MODELS: JSON.stringify([
      {
        id: 'c1',
        upstreamModel: 'claude-opus-5-6',
        provider: 'Anthropic',
        protocol: 'claude-sdk',
        efforts: ['low', 'high'],
        instructions: 'Be concise.',
      },
      {
        id: 'g1',
        upstreamModel: 'gemini-4-neon',
        provider: 'Google',
        protocol: 'agy-cli',
        efforts: ['minimal', 'low', 'high'],
      },
      {
        id: 'x1',
        upstreamModel: 'gpt-6.2-sol',
        provider: 'OpenAI',
        protocol: 'codex-sdk',
        efforts: ['low', 'high'],
      },
    ]),
  }, null, {
    claude: {
      query(params) {
        capturedClaudeCalls.push(params);
        return makeAsyncIterable([
          { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'Claude thinking...' } } },
          { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello ' } } },
          { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: params.prompt } } },
          { type: 'stream_event', event: { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 12 } } },
          {
            type: 'result',
            subtype: 'success',
            is_error: false,
            total_cost_usd: 0.0042,
            usage: { input_tokens: 20, cache_read_input_tokens: 5, cache_creation_input_tokens: 3, output_tokens: 12 },
          },
        ]);
      },
    },
    codex: {
      createCodex() {
        return {
          startThread(threadOptions) {
            capturedCodexCalls.push({ threadOptions });
            return {
              async runStreamed(input) {
                capturedCodexCalls.at(-1).input = input;
                return {
                  events: makeAsyncIterable([
                    { type: 'item.updated', item: { id: 'r1', type: 'reasoning', text: 'Codex step 1.' } },
                    { type: 'item.completed', item: { id: 'r1', type: 'reasoning', text: 'Codex step 1. Step 2.' } },
                    { type: 'item.updated', item: { id: 'm1', type: 'agent_message', text: 'Codex: ' } },
                    { type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'Codex: ' + input } },
                    { type: 'item.completed', item: { id: 't1', type: 'mcp_tool_call', tool: 'read_spec', arguments: { path: 'README.md' } } },
                    {
                      type: 'turn.completed',
                      usage: { input_tokens: 50000, cached_input_tokens: 10000, output_tokens: 5000, reasoning_tokens: 1000 },
                    },
                  ]),
                };
              },
            };
          },
        };
      },
    },
  });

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
  assert.equal(claudeResult.stopReason, 'stop');
  assert.deepEqual(claudeEvents.filter(e => e.type === 'reasoning.summary').map(e => e.text), ['Claude thinking...']);
  assert.ok(claudeEvents.some(e => e.type === 'thinking.active'));
  assert.deepEqual(claudeEvents.filter(e => e.type === 'output.delta').map(e => e.text), ['Hello ', 'world']);
  assert.equal(capturedClaudeCalls.length, 1);
  assert.deepEqual(capturedClaudeCalls[0].options.tools, []);
  assert.equal(capturedClaudeCalls[0].options.permissionMode, 'dontAsk');
  assert.equal(capturedClaudeCalls[0].options.maxTurns, 1);
  assert.equal(capturedClaudeCalls[0].options.persistSession, false);
  assert.deepEqual(capturedClaudeCalls[0].options.settingSources, []);
  assert.equal(capturedClaudeCalls[0].options.effort, 'high');
  assert.equal(capturedClaudeCalls[0].options.systemPrompt, 'Be concise.');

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
  assert.deepEqual(codexEvents.filter(e => e.type === 'tool.called').map(e => e.tool), ['read_spec']);
  assert.equal(capturedCodexCalls.length, 1);
  assert.equal(capturedCodexCalls[0].threadOptions.sandboxMode, 'read-only');
  assert.equal(capturedCodexCalls[0].threadOptions.approvalPolicy, 'never');
  assert.equal(capturedCodexCalls[0].threadOptions.skipGitRepoCheck, true);
  assert.equal(capturedCodexCalls[0].threadOptions.networkAccessEnabled, false);
  assert.equal(capturedCodexCalls[0].threadOptions.webSearchMode, 'disabled');
  assert.equal(capturedCodexCalls[0].threadOptions.modelReasoningEffort, 'high');
});

test('maps GatewayClientError codes and AbortSignal cancellation without leaking raw stderr or credentials', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'specmark-cli-errors-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const slowBin = await createMockBin(dir, 'slow-cli', `
    console.log(JSON.stringify({ type: 'thinking_delta', delta: 'Still working...' }));
    setInterval(() => {}, 1000);
  `);

  const gateway = createGateway({
    PATH: process.env.PATH,
    TMPDIR: dir,
    SPECMARK_AGY_BIN: slowBin,
    SPECMARK_MODELS: JSON.stringify([
      { id: 'rl', upstreamModel: 'claude-opus-5-5', provider: 'Anthropic', protocol: 'claude-sdk' },
      { id: 'auth', upstreamModel: 'gpt-6.2-sol', provider: 'OpenAI', protocol: 'codex-sdk' },
      { id: 'slow', upstreamModel: 'gemini-4-neon', provider: 'Google', protocol: 'agy-cli' },
    ]),
  }, null, {
    claude: {
      query: () => ({
        async *[Symbol.asyncIterator]() {
          throw new GatewayClientError('rate_limited', 'HTTP 429 sk-ant-secret-token-leak', { statusCode: 429, retryable: true });
        },
      }),
    },
    codex: {
      createCodex: () => {
        throw new GatewayClientError('auth_failed', 'Unauthorized Bearer sk-openai-secret-leak');
      },
    },
  });

  await assert.rejects(
    gateway.run({ modelId: 'rl', prompt: 'Hi' }),
    error => error.code === 'UPSTREAM_ERROR'
      && error.failureKind === 'rate_limited'
      && error.retryable === true
      && !error.message.includes('sk-ant-secret-token-leak'),
  );

  await assert.rejects(
    gateway.run({ modelId: 'auth', prompt: 'Hi' }),
    error => error.code === 'NOT_CONFIGURED'
      && !error.message.includes('sk-openai-secret-leak'),
  );

  const missingAgyGateway = createGateway({
    PATH: process.env.PATH,
    TMPDIR: dir,
    SPECMARK_AGY_BIN: join(dir, 'nonexistent-agy-binary'),
    SPECMARK_MODELS: JSON.stringify([
      { id: 'missing-agy', upstreamModel: 'gemini-4-neon', provider: 'Google', protocol: 'agy-cli' },
    ]),
  }, null);

  await assert.rejects(
    missingAgyGateway.run({ modelId: 'missing-agy', prompt: 'Hi' }),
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

test('agent-gateway bridge unit helpers map costUsdMicros, usage, and error codes safely', () => {
  const usageWithCost = mapGatewayUsage({
    inputTokens: 100,
    outputTokens: 50,
    cacheReadTokens: 10,
    cacheWriteTokens: 5,
    reasoningTokens: 20,
    costUsdMicros: 1250,
  }, { cacheTokensAddToInput: true });
  assert.deepEqual(usageWithCost, {
    uncachedInputTokens: 100,
    outputTokens: 50,
    cacheReadTokens: 10,
    cacheWriteTokens: 5,
    reasoningTokens: 20,
    costUsd: 0.00125,
  });

  const usageWithoutCost = mapGatewayUsage({
    inputTokens: 100,
    outputTokens: 50,
    costUsdMicros: 0,
  }, { cacheTokensAddToInput: false });
  assert.equal(usageWithoutCost.costUsd, undefined);
  assert.equal(usageWithoutCost.inputTokens, 100);

  const doneFrame = mapGatewayStreamEvent({
    type: 'done',
    model: 'claude-opus-5-5',
    finishReason: 'length',
    usage: { inputTokens: 0, outputTokens: 0, reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsdMicros: 0 },
  }, { sawUsage: true });
  assert.equal(doneFrame.stopReason, 'length');
  assert.equal(doneFrame.done, true);
  assert.equal(doneFrame.usage, undefined);

  const unavail = mapGatewayClientError(new GatewayClientError('provider_unavailable', 'raw stderr /secret/path'), { providerLabel: 'Test SDK' });
  assert.equal(unavail.cliCode, 'UPSTREAM_UNAVAILABLE');
  assert.ok(!unavail.message.includes('/secret/path'));

  const cancelled = mapGatewayClientError(new GatewayClientError('cancelled', 'aborted'), { providerLabel: 'Test SDK' });
  assert.equal(cancelled.name, 'AbortError');
});

test('cliAgy supports injectable spawn for deterministic tests', async () => {
  const spawned = [];
  const frames = [];
  const { EventEmitter } = await import('node:events');
  const { PassThrough } = await import('node:stream');

  await cliAgy.run({
    model: 'gemini-4-neon',
    prompt: '-hello',
    settings: { effort: 'minimal', maxTokens: 512 },
    env: { PATH: '/usr/bin:/bin', AGY_LLM_GATEWAY_URL: 'https://forbidden.invalid' },
    consume: frame => { frames.push(frame); },
    spawn(cmd, args, options) {
      spawned.push({ cmd, args, options });
      const child = new EventEmitter();
      child.pid = 0;
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => true;
      queueMicrotask(() => {
        child.stdout.write(`${JSON.stringify({ type: 'text_delta', delta: 'Injected ok' })}\n`);
        child.stdout.end();
        child.stderr.end();
        child.emit('close', 0, null);
      });
      return child;
    },
  });

  assert.equal(spawned.length, 1);
  assert.equal(spawned[0].cmd, 'agy');
  assert.ok(spawned[0].args.includes('-p=-hello'));
  assert.ok(!spawned[0].args.includes('-p'));
  assert.ok(spawned[0].args.includes('--disable-slash-commands'));
  assert.ok(spawned[0].args.includes('--effort'));
  assert.ok(spawned[0].args.includes('low'));
  assert.ok(!spawned[0].args.includes('--thought-level'));
  assert.ok(!spawned[0].args.includes('--max-tokens'));
  assert.equal(spawned[0].options.env.AGY_LLM_GATEWAY_URL, undefined);
  assert.ok(frames.some(frame => frame.output === 'Injected ok'));
});
