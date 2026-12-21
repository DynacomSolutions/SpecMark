import { normalUsage } from './shared.js';

const namedTools = new Set(['function_call', 'custom_tool_call', 'mcp_call']);
const builtInTools = new Map([
  ['web_search_call', 'web_search'],
  ['file_search_call', 'file_search'],
  ['code_interpreter_call', 'code_interpreter'],
  ['computer_call', 'computer'],
  ['image_generation_call', 'image_generation'],
]);
const tool = item => ({
  name: namedTools.has(item.type) ? item.name : builtInTools.get(item.type),
  id: item.call_id ?? item.id,
});
const usageOf = usage => normalUsage(usage, { input: usage?.input_tokens, output: usage?.output_tokens });

function read(body) {
  const parts = body.output ?? [];
  return {
    output: parts.filter(item => item.type === 'message' && item.role === 'assistant')
      .flatMap(message => message.content ?? []).filter(part => part.type === 'output_text')
      .map(part => part.text).join(''),
    summaries: parts.filter(item => item.type === 'reasoning').flatMap(item => item.summary ?? [])
      .filter(part => part.type === 'summary_text').map(part => part.text),
    tools: parts.map(tool),
    usage: usageOf(body.usage),
    error: Boolean(body.error || (body.status && body.status !== 'completed')),
  };
}

export const responses = {
  versions: ['v1'],
  path: () => '/responses',
  payload(model, prompt, { temperature, maxTokens, effort, json, reasoningSummaries, instructions }, stream) {
    return {
      model,
      input: [{ role: 'user', content: [{ type: 'input_text', text: prompt }] }],
      instructions,
      stream,
      store: false,
      temperature,
      max_output_tokens: maxTokens,
      ...(effort !== undefined || reasoningSummaries ? {
        reasoning: { effort, summary: reasoningSummaries ? 'auto' : undefined },
      } : {}),
      ...(json && { text: { format: { type: 'json_object' } } }),
    };
  },
  json: read,
  frame(body, event) {
    switch (body.type ?? event) {
      case 'response.output_text.delta':
        return { output: body.delta };
      case 'response.reasoning_summary_text.delta':
        return { summaries: [body.delta] };
      case 'response.output_item.added':
      case 'response.output_item.done':
        return body.item ? { tools: [tool(body.item)] } : {};
      case 'response.completed':
        return { ...read(body.response), done: true, snapshot: true };
      case 'response.failed':
      case 'response.incomplete':
        return { usage: usageOf(body.response?.usage), error: true };
      case 'error':
        return { error: true };
      default:
        return {};
    }
  },
};
