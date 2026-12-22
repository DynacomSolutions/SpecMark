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
const usageOf = usage => normalUsage(usage, {
  inputTokens: usage?.input_tokens,
  outputTokens: usage?.output_tokens,
  cacheReadTokens: usage?.input_tokens_details?.cached_tokens,
  cacheWriteTokens: usage?.input_tokens_details?.cache_write_tokens,
  reasoningTokens: usage?.output_tokens_details?.reasoning_tokens,
});
const serviceTiers = new Set(['default', 'priority', 'fast']);

function read(body) {
  const parts = body.output ?? [];
  const incompleteReason = body.incomplete_details?.reason;
  const truncated = incompleteReason === 'max_output_tokens';
  const stopReason = truncated
    ? 'max_output_tokens'
    : body.status === 'incomplete' ? 'incomplete' : body.status === 'completed' ? 'completed' : undefined;
  return {
    responseModel: body.response_model ?? body.model,
    responseServiceTier: serviceTiers.has(body.service_tier) ? body.service_tier : undefined,
    output: parts.filter(item => item.type === 'message' && item.role === 'assistant')
      .flatMap(message => message.content ?? []).filter(part => part.type === 'output_text')
      .map(part => part.text).join(''),
    summaries: parts.filter(item => item.type === 'reasoning').flatMap(item => item.summary ?? [])
      .filter(part => part.type === 'summary_text').map(part => part.text),
    tools: parts.map(tool),
    usage: usageOf(body.usage),
    ...(stopReason && { stopReason }),
    error: Boolean(body.error || (body.status && body.status !== 'completed' && !truncated)),
  };
}

export const responses = {
  versions: ['v1'],
  unversionedAppRoute: /^\/gateway\/[^/]+$/,
  path: () => '/responses',
  payload(model, prompt, { temperature, maxTokens, effort, json, reasoningSummaries, instructions, nativeMode }, stream) {
    return {
      model,
      input: [{ role: 'user', content: [{ type: 'input_text', text: prompt }] }],
      instructions,
      stream,
      store: false,
      service_tier: nativeMode?.serviceTier,
      temperature,
      max_output_tokens: maxTokens,
      ...(effort !== undefined || reasoningSummaries ? {
        reasoning: {
          ...(effort !== undefined ? { effort } : {}),
          ...(reasoningSummaries ? { summary: 'detailed' } : {}),
        },
      } : {}),
      ...(json && { text: { format: { type: 'json_object' } } }),
    };
  },
  json: read,
  frame(body, event) {
    switch (body.type ?? event) {
      case 'response.created':
      case 'response.in_progress':
        return {
          responseModel: body.response?.response_model ?? body.response?.model,
          responseServiceTier: serviceTiers.has(body.response?.service_tier) ? body.response.service_tier : undefined,
        };
      case 'response.output_text.delta':
        return { output: body.delta };
      case 'response.reasoning_summary_text.delta':
      case 'response.reasoning_text.delta':
        return { summaries: [body.delta] };
      case 'response.reasoning_summary_part.added':
        return body.part?.text ? { summaries: [body.part.text] } : {};
      case 'response.output_item.added':
        return body.item ? { tools: [tool(body.item)] } : {};
      case 'response.output_item.done': {
        if (!body.item) return {};
        if (body.item.type === 'reasoning') {
          const summaries = (body.item.summary ?? [])
            .filter(part => part.type === 'summary_text' && typeof part.text === 'string' && part.text.length > 0)
            .map(part => part.text);
          return summaries.length ? { summaries, snapshot: true } : {};
        }
        return { tools: [tool(body.item)] };
      }
      case 'response.completed':
        return { ...read(body.response), done: true, snapshot: true };
      case 'response.failed':
        return { ...read(body.response ?? {}), snapshot: true, error: true };
      case 'response.incomplete': {
        const parsed = read(body.response ?? {});
        if (parsed.stopReason === 'max_output_tokens') {
          return { ...parsed, done: true, snapshot: true, error: false };
        }
        return { ...parsed, stopReason: parsed.stopReason ?? 'incomplete', snapshot: true, error: true };
      }
      case 'error':
        return { usage: usageOf(body.usage), error: true };
      default:
        return {};
    }
  },
};
