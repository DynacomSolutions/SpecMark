import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { query as claudeQuery } from '@anthropic-ai/claude-agent-sdk';
import { buildSanitizedCliEnv, createSdkError, resolveOptionalCliBinary } from './cli-shared.js';
import { messages } from './messages.js';
import { normalUsage, text } from './shared.js';

const MAX_STDERR_BYTES = 8192;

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
  if (!text(env?.HOME)) {
    extra.HOME = tmpdir();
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

export function buildClaudeSdkOptions({ model, settings = {}, env = process.env, abortController, stderr } = {}) {
  const cliEnv = buildClaudeCliEnv(env);
  const pathToClaudeCodeExecutable = resolveOptionalCliBinary(env, 'SPECMARK_CLAUDE_BIN');
  return {
    env: cliEnv,
    cwd: cliEnv.TMPDIR || tmpdir(),
    includePartialMessages: true,
    persistSession: false,
    tools: [],
    permissionMode: 'dontAsk',
    maxTurns: 1,
    settingSources: [],
    ...(text(model) && { model }),
    ...(text(settings.effort) && { effort: settings.effort }),
    ...(text(settings.instructions) && settings.explicitInstructions === true && { systemPrompt: settings.instructions }),
    ...(pathToClaudeCodeExecutable && { pathToClaudeCodeExecutable }),
    ...(abortController && { abortController }),
    ...(typeof stderr === 'function' && { stderr }),
  };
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

    case 'rate_limit_event': {
      if (event.rate_limit_info?.status === 'rejected') {
        return {
          error: true,
          errorMessage: 'Claude Agent SDK rate limit rejected',
        };
      }
      return {};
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
      const errorsEntry = Array.isArray(event.errors)
        ? text(event.errors.find(item => typeof item === 'string' && item.trim()))
        : undefined;
      return {
        ...(responseModel && { responseModel }),
        ...(resultText && !isError && { output: resultText }),
        ...(usage && { usage }),
        ...(stopReason && { stopReason }),
        snapshot: true,
        done: !isError,
        finished: true,
        ...(isError && {
          error: true,
          errorMessage: text(event.error) ?? errorsEntry ?? text(event.result) ?? 'Claude Agent SDK returned an error',
        }),
      };
    }

    case 'error':
      return {
        usage: claudeUsageOf(event.usage, event.total_cost_usd),
        error: true,
        errorMessage: text(event.error?.message) ?? text(event.message) ?? 'Claude Agent SDK returned an error',
      };

    default:
      return {};
  }
}

export function createClaudeSdkAdapter({ queryFn = claudeQuery } = {}) {
  return {
    transport: 'cli',
    sdk: '@anthropic-ai/claude-agent-sdk',
    providerSlug: 'claude',
    cacheTokensAddToInput: true,
    binEnvVar: 'SPECMARK_CLAUDE_BIN',
    async run({ model, prompt, settings, env, signal, consume, queryFn: runQueryFn }) {
      if (signal?.aborted) {
        throw createSdkError({ provider: 'Claude Agent SDK', signal });
      }

      const abortController = new AbortController();
      const onAbort = () => abortController.abort(signal.reason);
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      let stderr = '';
      const options = buildClaudeSdkOptions({
        model,
        settings,
        env,
        abortController,
        stderr(chunk) {
          if (typeof chunk === 'string' && stderr.length < MAX_STDERR_BYTES) {
            stderr += chunk.slice(0, MAX_STDERR_BYTES - stderr.length);
          }
        },
      });

      const invokeQuery = typeof runQueryFn === 'function' ? runQueryFn : queryFn;
      let stream;
      try {
        stream = invokeQuery({ prompt, options });
        for await (const event of stream) {
          if (signal?.aborted) {
            throw createSdkError({ provider: 'Claude Agent SDK', signal });
          }
          const frame = parseClaudeCliEvent(event);
          if (frame.error) {
            if (frame.usage) await consume({ usage: frame.usage });
            throw createSdkError({
              provider: 'Claude Agent SDK',
              error: frame.errorMessage,
              stderr,
              signal,
            });
          }
          await consume(frame);
        }
      } catch (error) {
        if (error?.name === 'AbortError' || error?.cliCode) throw error;
        throw createSdkError({
          provider: 'Claude Agent SDK',
          error,
          stderr,
          signal,
        });
      } finally {
        if (signal) {
          signal.removeEventListener('abort', onAbort);
        }
        try { stream?.close?.(); } catch { /* ignore cleanup errors */ }
      }
    },
  };
}

export const cliClaude = createClaudeSdkAdapter();
