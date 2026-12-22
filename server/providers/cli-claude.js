import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSanitizedCliEnv, resolveCliBinary, runCliNdjson } from './cli-shared.js';
import { messages } from './messages.js';
import { normalUsage, text } from './shared.js';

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

export function buildClaudeCliEnv(env = process.env) {
  const extra = {};
  if (!text(env?.ANTHROPIC_AUTH_TOKEN) && text(env?.ANTHROPIC_BASE_URL) && text(env?.SPECMARK_GATEWAY_KEY_CLAUDE)) {
    extra.ANTHROPIC_AUTH_TOKEN = env.SPECMARK_GATEWAY_KEY_CLAUDE.trim();
  }
  if (!text(env?.CLAUDE_CONFIG_DIR)) {
    extra.CLAUDE_CONFIG_DIR = join(tmpdir(), 'specmark-claude-config');
  }
  return buildSanitizedCliEnv(env, {
    allowKeys: CLAUDE_ALLOWED_ENV_KEYS,
    allowPrefixes: CLAUDE_ALLOWED_ENV_PREFIXES,
    extra,
  });
}

function claudeUsageOf(usage, totalCostUsd) {
  const source = usage && typeof usage === 'object' ? { ...usage } : {};
  if (totalCostUsd !== undefined && source.cost_usd === undefined && source.costUsd === undefined) {
    source.cost_usd = totalCostUsd;
  }
  return normalUsage(source, {
    uncachedInputTokens: source.input_tokens,
    outputTokens: source.output_tokens,
    cacheWriteTokens: source.cache_creation_input_tokens,
    cacheReadTokens: source.cache_read_input_tokens,
    reasoningTokens: source.reasoning_tokens,
  });
}

export function buildClaudeCliArgs(model, settings = {}) {
  const args = [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--no-session-persistence',
    '--tools', '',
  ];
  if (text(model)) args.push('--model', model);
  if (text(settings.effort)) args.push('--effort', settings.effort);
  if (text(settings.instructions) && settings.explicitInstructions === true) {
    args.push('--system-prompt', settings.instructions);
  }
  return args;
}

export function parseClaudeCliEvent(event) {
  if (!event || typeof event !== 'object') return {};

  switch (event.type) {
    case 'system':
      if (event.subtype === 'init') {
        return {
          ...(text(event.model) && { responseModel: event.model }),
        };
      }
      return {};

    case 'stream_event':
      if (event.event && typeof event.event === 'object') {
        const frame = messages.frame(event.event, event.event.type);
        // Do not terminate on message_stop inside stream_event so we still read the final result event with cost/usage.
        if (frame.done) {
          const { done: _done, ...rest } = frame;
          return { ...rest, finished: true };
        }
        return frame;
      }
      return {};

    case 'assistant': {
      const msg = event.message;
      if (!msg || typeof msg !== 'object') return {};
      return {
        ...messages.json(msg),
        snapshot: true,
      };
    }

    case 'result': {
      const isError = event.is_error === true || (text(event.subtype) && event.subtype !== 'success');
      const stopReason = text(event.stop_reason);
      const usage = claudeUsageOf(event.usage, event.total_cost_usd);
      const resultText = text(event.result);
      const modelKeys = event.modelUsage && typeof event.modelUsage === 'object'
        ? Object.keys(event.modelUsage)
        : [];
      const responseModel = text(event.model) ?? text(modelKeys[0]);
      return {
        ...(responseModel && { responseModel }),
        ...(resultText && !isError && { output: resultText }),
        ...(usage && { usage }),
        ...(stopReason && { stopReason }),
        snapshot: true,
        done: !isError,
        finished: true,
        ...(isError && { error: true, errorMessage: text(event.error) ?? text(event.result) ?? 'Claude CLI returned an error' }),
      };
    }

    case 'error':
      return {
        usage: claudeUsageOf(event.usage, event.total_cost_usd),
        error: true,
        errorMessage: text(event.error?.message) ?? text(event.message) ?? 'Claude CLI returned an error',
      };

    default:
      return {};
  }
}

export const cliClaude = {
  transport: 'cli',
  providerSlug: 'claude',
  cacheTokensAddToInput: true,
  defaultBin: 'claude',
  binEnvVar: 'SPECMARK_CLAUDE_BIN',
  async run({ model, prompt, settings, env, signal, consume, killGraceMs }) {
    const bin = resolveCliBinary(env, 'SPECMARK_CLAUDE_BIN', 'claude');
    const args = buildClaudeCliArgs(model, settings);
    const cliEnv = buildClaudeCliEnv(env);

    await runCliNdjson({
      bin,
      args,
      stdinText: prompt,
      env: cliEnv,
      signal,
      killGraceMs,
      async onEvent(event) {
        const frame = parseClaudeCliEvent(event);
        await consume(frame);
        return frame.done === true;
      },
    });
  },
};
