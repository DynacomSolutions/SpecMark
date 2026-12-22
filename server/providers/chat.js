import { normalUsage, text } from './shared.js';

function read(body, streaming) {
  const choice = body.choices?.[0];
  const message = streaming ? choice?.delta : choice?.message;
  const finishReason = text(choice?.finish_reason);
  const usage = body.usage;
  return {
    responseModel: body.response_model ?? body.model,
    output: message?.content,
    summaries: [message?.reasoning_summary ?? body.reasoning_summary ?? message?.reasoning_content ?? message?.reasoning],
    tools: (message?.tool_calls ?? []).map(call => ({ name: call.function?.name, id: call.id })),
    usage: normalUsage(usage, {
      inputTokens: usage?.prompt_tokens ?? usage?.input_tokens,
      outputTokens: usage?.completion_tokens ?? usage?.output_tokens,
      cacheReadTokens: usage?.prompt_tokens_details?.cached_tokens ?? usage?.input_tokens_details?.cached_tokens,
      cacheWriteTokens: usage?.prompt_tokens_details?.cache_write_tokens ?? usage?.input_tokens_details?.cache_write_tokens,
      reasoningTokens: usage?.completion_tokens_details?.reasoning_tokens ?? usage?.output_tokens_details?.reasoning_tokens,
    }),
    ...(finishReason && { stopReason: finishReason }),
    error: Boolean(body.error),
  };
}

export const chat = {
  versions: ['v1'],
  path: () => '/chat/completions',
  payload(model, prompt, { temperature, maxTokens, effort, json }, stream) {
    return {
      model,
      messages: [{ role: 'user', content: prompt }],
      stream,
      temperature,
      max_tokens: maxTokens,
      reasoning_effort: effort,
      ...(json && { response_format: { type: 'json_object' } }),
      ...(stream && { stream_options: { include_usage: true } }),
    };
  },
  json: body => read(body, false),
  frame: body => read(body, true),
  doneMarker: true,
};
