export function createEventFactory(provider, model, clock = Date.now) {
    const startedAtMs = clock();
    const base = () => {
        const timestampMs = clock();
        return {
            timestampMs,
            elapsedMs: Math.max(0, timestampMs - startedAtMs),
            provider,
            model,
        };
    };
    return {
        startedAtMs,
        now: clock,
        elapsed: () => Math.max(0, clock() - startedAtMs),
        base,
        start(extra) {
            return {
                type: "start",
                ...base(),
                ...(extra?.authMode !== undefined ? { authMode: extra.authMode } : {}),
                ...(extra?.requestId !== undefined ? { requestId: extra.requestId } : {}),
            };
        },
        thinkingDelta(delta, index) {
            return {
                type: "thinking_delta",
                ...base(),
                delta,
                ...(index !== undefined ? { index } : {}),
            };
        },
        textDelta(delta, index) {
            return {
                type: "text_delta",
                ...base(),
                delta,
                ...(index !== undefined ? { index } : {}),
            };
        },
        toolCallDelta(payload) {
            return {
                type: "tool_call_delta",
                ...base(),
                index: payload.index,
                argumentsDelta: payload.argumentsDelta,
                ...(payload.id !== undefined ? { id: payload.id } : {}),
                ...(payload.name !== undefined ? { name: payload.name } : {}),
            };
        },
        toolCall(toolCall, index) {
            return {
                type: "tool_call",
                ...base(),
                toolCall,
                ...(index !== undefined ? { index } : {}),
            };
        },
        usage(usage) {
            return {
                type: "usage",
                ...base(),
                usage,
            };
        },
        done(payload) {
            return {
                type: "done",
                ...base(),
                finishReason: payload.finishReason,
                ...(payload.usage !== undefined ? { usage: payload.usage } : {}),
                ...(payload.timing !== undefined ? { timing: payload.timing } : {}),
            };
        },
        error(error) {
            return {
                type: "error",
                ...base(),
                error,
            };
        },
    };
}
//# sourceMappingURL=events.js.map