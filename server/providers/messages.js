import { normalUsage } from './shared.js';

const tool = block => ({ name: block.name, id: block.id });
const speedOf = usage => usage?.speed === 'fast' || usage?.speed === 'standard' ? usage.speed : undefined;
const usageOf = usage => normalUsage(usage, {
  uncachedInputTokens: usage?.input_tokens,
  outputTokens: usage?.output_tokens,
  cacheWriteTokens: usage?.cache_creation_input_tokens,
  cacheReadTokens: usage?.cache_read_input_tokens,
  reasoningTokens: usage?.reasoning_tokens,
});

export const messages = {
  cacheTokensAddToInput: true,
  versions: ['v1'],
  path: () => '/messages',
  headers: { 'anthropic-version': '2023-06-01' },
  needsMaxTokens: true,
  payload(model, prompt, { temperature, maxTokens, effort, instructions, nativeMode }, stream) {
    return {
      model,
      messages: [{ role: 'user', content: prompt }],
      stream,
      speed: nativeMode?.speed,
      ...(instructions && { system: [{ type: 'text', text: instructions }] }),
      temperature,
      max_tokens: maxTokens,
      ...(effort !== undefined && { output_config: { effort } }),
    };
  },
  json(body) {
    const blocks = body.content ?? [];
    return {
      responseModel: body.response_model ?? body.model,
      responseSpeed: speedOf(body.usage),
      output: blocks.filter(block => block.type === 'text').map(block => block.text).join(''),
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
      case 'message_delta':
        return { responseSpeed: speedOf(body.usage), usage: usageOf(body.usage) };
      case 'content_block_start': {
        const block = body.content_block;
        if (block?.type === 'text') return { output: block.text };
        if (block?.type === 'tool_use' || block?.type === 'server_tool_use') return { tools: [tool(block)] };
        return {};
      }
      case 'content_block_delta':
        return body.delta?.type === 'text_delta' ? { output: body.delta.text } : {};
      case 'message_stop':
        return { done: true };
      case 'error':
        return { usage: usageOf(body.usage), error: true };
      default:
        return {};
    }
  },
};
