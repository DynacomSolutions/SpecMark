import { normalUsage } from './shared.js';

function read(body, streaming) {
  const message = streaming ? body.choices?.[0]?.delta : body.choices?.[0]?.message;
  return {
    output: message?.content,
    summaries: [message?.reasoning_summary ?? body.reasoning_summary],
    tools: (message?.tool_calls ?? []).map(call => ({ name: call.function?.name, id: call.id })),
    usage: normalUsage(body.usage, {
      input: body.usage?.prompt_tokens ?? body.usage?.input_tokens,
      output: body.usage?.completion_tokens ?? body.usage?.output_tokens,
    }),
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
