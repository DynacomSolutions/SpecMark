import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentGatewayClient } from '@ergondev/agent-gateway';
import { streamThroughAgentGateway } from './agent-gateway.js';
import { buildSanitizedCliEnv } from './cli-shared.js';
import { text } from './shared.js';

const CLAUDE_ALLOWED_ENV_KEYS = [
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_API_KEY',
  'CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY',
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
];
const CLAUDE_ALLOWED_ENV_PREFIXES = ['CLAUDE_'];

function resolveBaseTmp(env) {
  return text(env?.TMPDIR)?.trim() || tmpdir();
}

export function buildClaudeCliEnv(env = process.env) {
  const baseTmp = resolveBaseTmp(env);
  const extra = {};
  if (!text(env?.ANTHROPIC_AUTH_TOKEN) && text(env?.ANTHROPIC_BASE_URL) && text(env?.SPECMARK_GATEWAY_KEY_CLAUDE)) {
    extra.ANTHROPIC_AUTH_TOKEN = env.SPECMARK_GATEWAY_KEY_CLAUDE.trim();
  }
  if (!text(env?.CLAUDE_CONFIG_DIR)) {
    extra.CLAUDE_CONFIG_DIR = join(baseTmp, 'specmark-claude-config');
  }
  if (!text(env?.HOME)) {
    extra.HOME = baseTmp;
  }
  return buildSanitizedCliEnv(env, {
    allowKeys: CLAUDE_ALLOWED_ENV_KEYS,
    allowPrefixes: CLAUDE_ALLOWED_ENV_PREFIXES,
    extra,
  });
}

export function buildClaudeQueryOptions(env = process.env) {
  const baseTmp = resolveBaseTmp(env);
  const cliEnv = buildClaudeCliEnv(env);
  const bin = text(env?.SPECMARK_CLAUDE_BIN)?.trim();
  return {
    tools: [],
    permissionMode: 'dontAsk',
    maxTurns: 1,
    persistSession: false,
    settingSources: [],
    cwd: baseTmp,
    env: cliEnv,
    ...(bin && !bin.includes('\0') ? { pathToClaudeCodeExecutable: bin } : {}),
  };
}

export const cliClaude = {
  transport: 'cli',
  providerSlug: 'claude',
  cacheTokensAddToInput: true,
  defaultBin: 'claude',
  binEnvVar: 'SPECMARK_CLAUDE_BIN',
  async run({ model, prompt, settings, env, signal, consume, query, loadSdk }) {
    const defaultQueryOptions = buildClaudeQueryOptions(env);
    const client = createAgentGatewayClient({
      claude: {
        defaultQueryOptions,
        ...(query ? { query } : {}),
        ...(loadSdk ? { loadSdk } : {}),
      },
    });

    const request = {
      provider: 'claude',
      authMode: 'sdk',
      model,
      prompt,
      signal,
      ...(text(settings?.effort) ? { reasoningEffort: settings.effort } : {}),
      ...(text(settings?.instructions) && settings.explicitInstructions === true
        ? { system: settings.instructions }
        : {}),
      ...(Number.isSafeInteger(settings?.maxTokens) && settings.maxTokens > 0
        ? { maxTokens: settings.maxTokens }
        : {}),
    };

    await streamThroughAgentGateway({
      client,
      request,
      consume,
      providerLabel: 'Claude SDK',
      cacheTokensAddToInput: true,
    });
  },
};
