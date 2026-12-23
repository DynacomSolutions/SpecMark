import { GatewayClientError, normalizeError } from "../errors.js";
import { createEventFactory } from "../events.js";
import { createRequestAbortController } from "../internal/abort.js";
import { buildSinglePrompt, safeParseJson, validateInferenceRequest, } from "../internal/messages.js";
import { emptyUsage, mergeUsage, usdToMicros } from "../internal/usage.js";
async function defaultLoadCodexSdk() {
    const specifier = "@openai/codex-sdk";
    try {
        const mod = (await import(specifier));
        if (typeof mod.Codex !== "function") {
            throw new Error("Loaded @openai/codex-sdk without a Codex constructor");
        }
        return { Codex: mod.Codex };
    }
    catch (error) {
        throw new GatewayClientError("provider_unavailable", 'Optional peer dependency "@openai/codex-sdk" is not installed or failed to load.', { provider: "codex", cause: error });
    }
}
function computeIncrementalDelta(previous, current) {
    if (current.startsWith(previous)) {
        return current.slice(previous.length);
    }
    return current;
}
/**
 * Official TypeScript SDK adapter for OpenAI Codex via @openai/codex-sdk.
 * Never shells out to the `codex` CLI binary.
 */
export class CodexSdkAdapter {
    name = "codex-sdk";
    supportedProviders = ["codex"];
    supportedAuthModes = ["sdk"];
    options;
    constructor(options = {}) {
        this.options = options;
    }
    async resolveCodex() {
        if (this.options.createCodex) {
            return this.options.createCodex();
        }
        const sdk = this.options.loadSdk
            ? await this.options.loadSdk()
            : await defaultLoadCodexSdk();
        return new sdk.Codex(this.options.codexOptions);
    }
    async *stream(request) {
        validateInferenceRequest(request);
        const events = createEventFactory(request.provider, request.model, this.options.clock);
        const managedAbort = createRequestAbortController(request.signal, request.timeoutMs);
        let ttftMs = null;
        const recordFirstToken = () => {
            if (ttftMs === null) {
                ttftMs = events.elapsed();
            }
        };
        let usage = emptyUsage();
        const finishReason = "stop";
        const itemTextState = new Map();
        const emittedToolIds = new Set();
        try {
            if (managedAbort.signal.aborted) {
                yield events.error(managedAbort.toError(request.provider, request.model));
                return;
            }
            const codex = await this.resolveCodex();
            const threadOptions = {
                ...this.options.defaultThreadOptions,
                ...request.adapterOptions,
                model: request.model,
            };
            if (request.reasoningEffort !== undefined) {
                threadOptions["modelReasoningEffort"] = request.reasoningEffort;
            }
            const thread = codex.startThread(threadOptions);
            const input = buildSinglePrompt(request);
            const turnOptions = {
                signal: managedAbort.signal,
            };
            if (request.responseFormat?.type === "json_schema") {
                turnOptions["outputSchema"] = request.responseFormat.jsonSchema.schema;
            }
            yield events.start({
                authMode: request.authMode ?? "sdk",
                requestId: request.metadata?.requestId,
            });
            const streamed = await thread.runStreamed(input, turnOptions);
            for await (const rawEvent of streamed.events) {
                if (managedAbort.signal.aborted) {
                    yield events.error(managedAbort.toError(request.provider, request.model));
                    return;
                }
                const eventType = rawEvent["type"];
                if (eventType === "item.started" ||
                    eventType === "item.updated" ||
                    eventType === "item.completed") {
                    const item = rawEvent["item"];
                    if (!item) {
                        continue;
                    }
                    const itemType = item["type"];
                    const itemId = typeof item["id"] === "string"
                        ? item["id"]
                        : `${String(itemType ?? "item")}_0`;
                    if (itemType === "reasoning") {
                        const fullText = typeof item["text"] === "string" ? item["text"] : "";
                        const prev = itemTextState.get(itemId) ?? "";
                        const delta = computeIncrementalDelta(prev, fullText);
                        if (delta.length > 0) {
                            itemTextState.set(itemId, fullText);
                            recordFirstToken();
                            yield events.thinkingDelta(delta);
                        }
                    }
                    else if (itemType === "agent_message" || itemType === "message") {
                        const fullText = typeof item["text"] === "string" ? item["text"] : "";
                        const prev = itemTextState.get(itemId) ?? "";
                        const delta = computeIncrementalDelta(prev, fullText);
                        if (delta.length > 0) {
                            itemTextState.set(itemId, fullText);
                            recordFirstToken();
                            yield events.textDelta(delta);
                        }
                    }
                    else if ((itemType === "mcp_tool_call" ||
                        itemType === "function_call" ||
                        itemType === "command_execution") &&
                        eventType === "item.completed" &&
                        !emittedToolIds.has(itemId)) {
                        emittedToolIds.add(itemId);
                        recordFirstToken();
                        const name = typeof item["tool"] === "string"
                            ? item["tool"]
                            : typeof item["name"] === "string"
                                ? item["name"]
                                : itemType === "command_execution"
                                    ? "command_execution"
                                    : "tool_call";
                        const rawArgs = item["arguments"] ??
                            (itemType === "command_execution"
                                ? { command: item["command"] }
                                : {});
                        const argumentsJson = typeof rawArgs === "string" ? rawArgs : JSON.stringify(rawArgs);
                        const toolCall = {
                            id: itemId,
                            name,
                            argumentsJson,
                            arguments: typeof rawArgs === "string" ? safeParseJson(rawArgs) : rawArgs,
                        };
                        yield events.toolCall(toolCall);
                    }
                }
                else if (eventType === "turn.completed") {
                    const rawUsage = rawEvent["usage"];
                    if (rawUsage) {
                        const patch = {
                            ...(typeof rawUsage["input_tokens"] === "number"
                                ? { inputTokens: rawUsage["input_tokens"] }
                                : {}),
                            ...(typeof rawUsage["output_tokens"] === "number"
                                ? { outputTokens: rawUsage["output_tokens"] }
                                : {}),
                            ...(typeof rawUsage["reasoning_tokens"] === "number"
                                ? { reasoningTokens: rawUsage["reasoning_tokens"] }
                                : {}),
                            ...(typeof rawUsage["cached_input_tokens"] === "number"
                                ? { cacheReadTokens: rawUsage["cached_input_tokens"] }
                                : {}),
                            ...(typeof rawUsage["cost_usd"] === "number"
                                ? { costUsdMicros: usdToMicros(rawUsage["cost_usd"]) }
                                : {}),
                        };
                        usage = mergeUsage(usage, patch);
                        yield events.usage(patch);
                    }
                }
                else if (eventType === "turn.failed" || eventType === "error") {
                    const errObj = rawEvent["error"];
                    const message = typeof errObj?.["message"] === "string"
                        ? errObj["message"]
                        : typeof rawEvent["message"] === "string"
                            ? rawEvent["message"]
                            : "Codex SDK turn failed";
                    yield events.error(normalizeError(new Error(message), {
                        provider: request.provider,
                        model: request.model,
                    }));
                    return;
                }
            }
            if (managedAbort.signal.aborted) {
                yield events.error(managedAbort.toError(request.provider, request.model));
                return;
            }
            yield events.done({
                finishReason,
                usage,
                timing: {
                    startedAtMs: events.startedAtMs,
                    ttftMs,
                    durationMs: events.elapsed(),
                },
            });
        }
        catch (error) {
            if (managedAbort.signal.aborted) {
                yield events.error(managedAbort.toError(request.provider, request.model));
                return;
            }
            yield events.error(normalizeError(error, { provider: request.provider, model: request.model }));
        }
        finally {
            managedAbort.cleanup();
        }
    }
}
//# sourceMappingURL=codex-sdk.js.map