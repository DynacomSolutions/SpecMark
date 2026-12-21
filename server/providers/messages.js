import { normalUsage } from './shared.js';

const tool = block => ({ name: block.name, id: block.id });
const usageOf = usage => normalUsage(usage, {
  input: usage?.input_tokens,
  output: usage?.output_tokens,
  extraInput: [usage?.cache_creation_input_tokens, usage?.cache_read_input_tokens],
});

export const messages = {
  versions: ['v1'],
  path: () => '/messages',
  headers: { 'anthropic-version': '2023-06-01' },
  needsMaxTokens: true,
  payload(model, prompt, { temperature, maxTokens, effort, instructions }, stream) {
    return {
      model,
      messages: [{ role: 'user', content: prompt }],
      stream,
      ...(instructions && { system: [{ type: 'text', text: instructions }] }),
      temperature,
      max_tokens: maxTokens,
      ...(effort !== undefined && { output_config: { effort } }),
    };
  },
  json(body) {
    const blocks = body.content ?? [];
    return {
      output: blocks.filter(block => block.type === 'text').map(block => block.text).join(''),
      tools: blocks.filter(block => block.type === 'tool_use' || block.type === 'server_tool_use').map(tool),
      usage: usageOf(body.usage),
      error: Boolean(body.error || body.type === 'error'),
    };
  },
  frame(body, event) {
    switch (body.type ?? event) {
      case 'message_start':
        return { usage: usageOf(body.message?.usage) };
      case 'message_delta':
        return { usage: usageOf(body.usage) };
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
        return { error: true };
      default:
        return {};
    }
  },
};
