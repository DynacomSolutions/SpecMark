import { normalUsage, text } from './shared.js';

function read(body) {
  const candidate = body.candidates?.[0];
  const allParts = candidate?.content?.parts ?? [];
  const parts = allParts.filter(part => !part.thought);
  const summaries = allParts
    .filter(part => part.thought === true && typeof part.text === 'string' && part.text.length > 0)
    .map(part => part.text);
  const usage = body.usageMetadata;
  const finishReason = text(candidate?.finishReason);
  return {
    responseModel: body.response_model ?? body.modelVersion,
    output: parts.map(part => part.text).join(''),
    ...(summaries.length && { summaries }),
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
    ...(finishReason && finishReason !== 'FINISH_REASON_UNSPECIFIED' && { stopReason: finishReason }),
    finished: Boolean(finishReason && finishReason !== 'FINISH_REASON_UNSPECIFIED'),
    error: Boolean(body.error || body.promptFeedback?.blockReason
      || (finishReason && !['STOP', 'MAX_TOKENS', 'FINISH_REASON_UNSPECIFIED'].includes(finishReason))),
  };
}

export const gemini = {
  reasoningTokensAddToOutput: true,
  versions: ['v1', 'v1beta'],
  path: (model, stream) => `/models/${encodeURIComponent(model)}:${stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`,
  payload(_model, prompt, { temperature, maxTokens, effort, json, reasoningSummaries }) {
    const thinkingConfig = typeof effort === 'number'
      ? { thinkingBudget: effort, ...(effort > 0 && { includeThoughts: true }) }
      : effort === undefined
        ? (reasoningSummaries ? { includeThoughts: true } : undefined)
        : { thinkingLevel: effort.toUpperCase(), includeThoughts: true };
    return {
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: {
        temperature,
        maxOutputTokens: maxTokens,
        responseMimeType: json ? 'application/json' : undefined,
        thinkingConfig,
      },
    };
  },
  json: read,
  frame: read,
};
