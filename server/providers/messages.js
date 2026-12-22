import { normalUsage, text } from './shared.js';

const DEFAULT_MAX_TOKENS = 64000;
const CLAUDE_5_MAX_TOKENS = 128000;
const LEGACY_DEFAULT_MAX_TOKENS = new Set([8192, 64000]);
const CLAUDE_128K_MODEL = /(?:^|[/:_-])claude-(?!haiku(?:[.-]|$))[a-z]+-(?:[5-9])(?:[.-]|$)/i;

const tool = block => ({ name: block.name, id: block.id });
const speedOf = usage => usage?.speed === 'fast' || usage?.speed === 'standard' ? usage.speed : undefined;
const usageOf = usage => normalUsage(usage, {
  uncachedInputTokens: usage?.input_tokens,
  outputTokens: usage?.output_tokens,
  cacheWriteTokens: usage?.cache_creation_input_tokens,
  cacheReadTokens: usage?.cache_read_input_tokens,
  reasoningTokens: usage?.reasoning_tokens,
});

function envClaudeMaxTokens() {
  const raw = process.env.SPECMARK_CLAUDE_MAX_TOKENS;
  if (raw === undefined) return undefined;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

export function defaultClaudeMaxTokensForModel(model) {
  return typeof model === 'string' && CLAUDE_128K_MODEL.test(model)
    ? CLAUDE_5_MAX_TOKENS
    : DEFAULT_MAX_TOKENS;
}

/**
 * Resolve Anthropic Messages `max_tokens` with model-aware headroom:
 * - Claude 5.x/6.x+ non-Haiku models (e.g. claude-opus-5-*, claude-sonnet-5-*, claude-fable-5-*)
 *   default to 128000 tokens; Claude 4.x, Haiku, and unknown models default to 64000.
 * - `SPECMARK_CLAUDE_MAX_TOKENS` can raise the floor further.
 * - Explicit per-request `settings.maxTokens` (`explicit: true`) is always respected verbatim.
 * - Non-explicit legacy config defaults (8192 or 64000 from SPECMARK_MODELS / cluster values)
 *   are upgraded to the model-aware floor so 5.x models receive 128000 even before cluster
 *   `claudeMaxTokens` values are bumped, while custom per-model caps (e.g. 200, 160000) stay intact.
 */
export function resolveClaudeMaxTokens(maxTokens, _effort, { explicit = false, model } = {}) {
  const envFloor = envClaudeMaxTokens();
  const baseFloor = defaultClaudeMaxTokensForModel(model);
  const floor = envFloor !== undefined ? Math.max(envFloor, baseFloor) : baseFloor;
  if (!Number.isSafeInteger(maxTokens) || maxTokens <= 0) return floor;
  if (explicit) return maxTokens;
  if (LEGACY_DEFAULT_MAX_TOKENS.has(maxTokens)) return floor;
  return maxTokens;
}

export const messages = {
  cacheTokensAddToInput: true,
  versions: ['v1'],
  path: () => '/messages',
  headers: { 'anthropic-version': '2023-06-01' },
  needsMaxTokens: true,
  resolveMaxTokens: (maxTokens, effort, explicit, model) => resolveClaudeMaxTokens(maxTokens, effort, { explicit, model }),
  payload(model, prompt, { temperature, maxTokens, effort, instructions, nativeMode, explicitMaxTokens, reasoningSummaries }, stream) {
    return {
      model,
      messages: [{ role: 'user', content: prompt }],
      stream,
      speed: nativeMode?.speed,
      ...(instructions && { system: [{ type: 'text', text: instructions }] }),
      temperature,
      max_tokens: resolveClaudeMaxTokens(maxTokens, effort, { explicit: explicitMaxTokens === true, model }),
      ...(reasoningSummaries && temperature === undefined && { thinking: { type: 'adaptive', display: 'summarized' } }),
      ...(effort !== undefined && { output_config: { effort } }),
    };
  },
  json(body) {
    const blocks = body.content ?? [];
    const thinking = blocks.filter(block => block.type === 'thinking').map(block => block.thinking).filter(Boolean).join('');
    const stopReason = text(body.stop_reason);
    return {
      responseModel: body.response_model ?? body.model,
      responseSpeed: speedOf(body.usage),
      output: blocks.filter(block => block.type === 'text').map(block => block.text).join(''),
      ...(thinking && { thinking }),
      ...(stopReason && { stopReason }),
      tools: blocks.filter(block => block.type === 'tool_use' || block.type === 'server_tool_use').map(tool),
      usage: usageOf(body.usage),
      error: Boolean(body.error || body.type === 'error'),
    };
  },
  frame(body, event) {
    switch (body.type ?? event) {
      case 'message_start':
        return {
          responseModel: body.message?.response_model ?? body.message?.model,
          responseSpeed: speedOf(body.message?.usage),
          usage: usageOf(body.message?.usage),
        };
      case 'message_delta': {
        const stopReason = text(body.delta?.stop_reason);
        return {
          responseSpeed: speedOf(body.usage),
          usage: usageOf(body.usage),
          ...(stopReason && { stopReason }),
        };
      }
      case 'content_block_start': {
        const block = body.content_block;
        if (block?.type === 'text') return { output: block.text };
        if (block?.type === 'thinking') {
          return text(block.thinking) ? { thinking: block.thinking } : { thinkingActive: true };
        }
        if (block?.type === 'redacted_thinking') return { thinkingActive: true };
        if (block?.type === 'tool_use' || block?.type === 'server_tool_use') return { tools: [tool(block)] };
        return {};
      }
      case 'content_block_delta':
        if (body.delta?.type === 'text_delta') return { output: body.delta.text };
        if (body.delta?.type === 'thinking_delta') {
          return text(body.delta.thinking) ? { thinking: body.delta.thinking } : { thinkingActive: true };
        }
        if (body.delta?.type === 'signature_delta') return { thinkingActive: true };
        return {};
      case 'message_stop':
        return { done: true };
      case 'error':
        return { usage: usageOf(body.usage), error: true };
      default:
        return {};
    }
  },
};
