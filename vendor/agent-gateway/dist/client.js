import { AgyCliAdapter, } from "./adapters/agy-cli.js";
import { ClaudeAgentSdkAdapter, } from "./adapters/claude-agent-sdk.js";
import { CodexSdkAdapter, } from "./adapters/codex-sdk.js";
import { GrokCliAdapter, } from "./adapters/grok-cli.js";
import { HttpApiAdapter, } from "./adapters/http-api.js";
import { GatewayClientError, normalizeError } from "./errors.js";
import { safeParseJson, validateInferenceRequest } from "./internal/messages.js";
import { assertDirectHttpAllowed } from "./internal/oauth-guard.js";
import { emptyUsage, mergeUsage } from "./internal/usage.js";
function mergeMetadata(defaults, override) {
    if (!defaults && !override) {
        return undefined;
    }
    const mergedTags = defaults?.tags || override?.tags
        ? { ...defaults?.tags, ...override?.tags }
        : undefined;
    return {
        ...defaults,
        ...override,
        ...(mergedTags ? { tags: mergedTags } : {}),
    };
}
export async function collectInferenceResponse(request, stream, clock = Date.now) {
    let startedAtMs;
    let ttftMs = null;
    let durationMs = null;
    let text = "";
    let thinking = "";
    let finishReason = "stop";
    let usage = emptyUsage();
    const toolCalls = [];
    const emittedToolIndices = new Set();
    const pendingToolDeltas = new Map();
    for await (const event of stream) {
        switch (event.type) {
            case "start": {
                startedAtMs = event.timestampMs;
                break;
            }
            case "thinking_delta": {
                if (ttftMs === null) {
                    ttftMs = event.elapsedMs;
                }
                thinking += event.delta;
                break;
            }
            case "text_delta": {
                if (ttftMs === null) {
                    ttftMs = event.elapsedMs;
                }
                text += event.delta;
                break;
            }
            case "tool_call_delta": {
                if (ttftMs === null) {
                    ttftMs = event.elapsedMs;
                }
                const existing = pendingToolDeltas.get(event.index) ?? {
                    id: event.id ?? `tool_${event.index}`,
                    name: event.name ?? "unknown",
                    argumentsJson: "",
                };
                if (event.id)
                    existing.id = event.id;
                if (event.name)
                    existing.name = event.name;
                existing.argumentsJson += event.argumentsDelta;
                pendingToolDeltas.set(event.index, existing);
                break;
            }
            case "tool_call": {
                if (ttftMs === null) {
                    ttftMs = event.elapsedMs;
                }
                if (event.index !== undefined) {
                    emittedToolIndices.add(event.index);
                }
                toolCalls.push(event.toolCall);
                break;
            }
            case "usage": {
                usage = mergeUsage(usage, event.usage);
                break;
            }
            case "done": {
                finishReason = event.finishReason;
                if (event.usage) {
                    usage = mergeUsage(usage, event.usage);
                }
                if (event.timing) {
                    startedAtMs = event.timing.startedAtMs;
                    ttftMs = event.timing.ttftMs ?? ttftMs;
                    durationMs = event.timing.durationMs;
                }
                else {
                    durationMs = event.elapsedMs;
                }
                break;
            }
            case "error": {
                throw event.error;
            }
        }
    }
    for (const [idx, pending] of pendingToolDeltas.entries()) {
        if (!emittedToolIndices.has(idx)) {
            toolCalls.push({
                id: pending.id,
                name: pending.name,
                argumentsJson: pending.argumentsJson || "{}",
                arguments: safeParseJson(pending.argumentsJson || "{}"),
            });
        }
    }
    const resolvedStartedAtMs = startedAtMs ?? clock();
    const timing = {
        startedAtMs: resolvedStartedAtMs,
        ttftMs,
        durationMs: durationMs ?? Math.max(0, clock() - resolvedStartedAtMs),
    };
    return {
        text,
        thinking,
        toolCalls,
        finishReason,
        usage,
        timing,
        provider: request.provider,
        model: request.model,
    };
}
export function createAgentGatewayClient(config = {}) {
    const clock = config.clock ?? Date.now;
    const httpAdapter = new HttpApiAdapter({ clock, ...config.http });
    const builtInAdapters = [
        new ClaudeAgentSdkAdapter({ clock, ...config.claude }),
        new CodexSdkAdapter({ clock, ...config.codex }),
        new AgyCliAdapter({ clock, ...config.agy }),
        new GrokCliAdapter({ clock, ...config.grok }),
        httpAdapter,
    ];
    const adapters = [
        ...(config.adapters ?? []),
        ...builtInAdapters,
    ];
    const resolveAdapter = (request) => {
        validateInferenceRequest(request);
        const rawAuthMode = request.authMode;
        const rawAuthModeSnake = request["auth_mode"];
        const standardAuthModes = new Set(["sdk", "cli", "api_key", "local"]);
        if ((rawAuthMode !== undefined &&
            (typeof rawAuthMode !== "string" || !standardAuthModes.has(rawAuthMode.trim().toLowerCase()))) ||
            (rawAuthModeSnake !== undefined &&
                (typeof rawAuthModeSnake !== "string" ||
                    !standardAuthModes.has(rawAuthModeSnake.trim().toLowerCase())))) {
            assertDirectHttpAllowed({
                provider: request.provider,
                model: request.model,
                authMode: rawAuthMode,
                auth_mode: rawAuthModeSnake,
                unsafeAllowOAuthDirectHttp: config.http?.unsafeAllowOAuthDirectHttp,
            });
        }
        for (const adapter of adapters) {
            if (!adapter.supportedProviders.includes(request.provider)) {
                continue;
            }
            if (request.authMode &&
                !adapter.supportedAuthModes.includes(request.authMode)) {
                continue;
            }
            return adapter;
        }
        throw new GatewayClientError("provider_unavailable", `No adapter registered for provider "${request.provider}"${request.authMode ? ` with authMode "${request.authMode}"` : ""}`, { provider: request.provider, model: request.model });
    };
    const enrichRequest = (request) => {
        const metadata = mergeMetadata(config.defaultMetadata, request.metadata);
        return metadata ? { ...request, metadata } : request;
    };
    async function* stream(request) {
        const enriched = enrichRequest(request);
        const adapter = resolveAdapter(enriched);
        try {
            yield* adapter.stream(enriched);
        }
        catch (error) {
            throw normalizeError(error, {
                provider: enriched.provider,
                model: enriched.model,
            });
        }
    }
    async function generate(request) {
        const enriched = enrichRequest(request);
        return collectInferenceResponse(enriched, stream(enriched), clock);
    }
    return {
        adapters,
        resolveAdapter,
        stream,
        generate,
    };
}
//# sourceMappingURL=client.js.map