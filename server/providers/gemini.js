import { normalUsage } from './shared.js';

function read(body) {
  const candidate = body.candidates?.[0];
  const parts = (candidate?.content?.parts ?? []).filter(part => !part.thought);
  const usage = body.usageMetadata;
  return {
    responseModel: body.response_model ?? body.modelVersion,
    output: parts.map(part => part.text).join(''),
    tools: parts.filter(part => part.functionCall)
      .map(({ functionCall }) => ({ name: functionCall.name, id: functionCall.id })),
    usage: normalUsage(usage, {
      inputTokens: usage?.promptTokenCount,
      toolInputTokens: usage?.toolUsePromptTokenCount,
      answerTokens: usage?.candidatesTokenCount,
      cacheReadTokens: usage?.cachedContentTokenCount,
      cacheWriteTokens: usage?.cacheWriteTokenCount,
      reasoningTokens: usage?.thoughtsTokenCount,
    }),
    finished: Boolean(candidate?.finishReason && candidate.finishReason !== 'FINISH_REASON_UNSPECIFIED'),
    error: Boolean(body.error || body.promptFeedback?.blockReason
      || (candidate?.finishReason && !['STOP', 'MAX_TOKENS', 'FINISH_REASON_UNSPECIFIED'].includes(candidate.finishReason))),
  };
}

export const gemini = {
  reasoningTokensAddToOutput: true,
  versions: ['v1', 'v1beta'],
  path: (model, stream) => `/models/${encodeURIComponent(model)}:${stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`,
  payload(_model, prompt, { temperature, maxTokens, effort, json }) {
    return {
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: {
        temperature,
        maxOutputTokens: maxTokens,
        responseMimeType: json ? 'application/json' : undefined,
        thinkingConfig: typeof effort === 'number' ? { thinkingBudget: effort }
          : effort === undefined ? undefined : { thinkingLevel: effort.toUpperCase() },
      },
    };
  },
  json: read,
  frame: read,
};
