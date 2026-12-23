import { GatewayClientError } from "../errors.js";
const RETIRED_PROVIDERS = new Set(["kimi", "moonshot", "moonshotai"]);
export function isRetiredProvider(provider) {
    const normalized = provider.trim().toLowerCase();
    return RETIRED_PROVIDERS.has(normalized) || normalized.startsWith("kimi");
}
export function validateInferenceRequest(request) {
    const rawProvider = String(request.provider ?? "").trim();
    if (!rawProvider) {
        throw new GatewayClientError("invalid_request", "InferenceRequest.provider is required");
    }
    if (isRetiredProvider(rawProvider)) {
        throw new GatewayClientError("invalid_request", `Provider "${rawProvider}" is retired and unsupported by @ergondev/agent-gateway`, { provider: rawProvider, model: request.model });
    }
    if (!request.model || !request.model.trim()) {
        throw new GatewayClientError("invalid_request", "InferenceRequest.model is required", {
            provider: request.provider,
        });
    }
    const hasPrompt = typeof request.prompt === "string" && request.prompt.length > 0;
    const hasMessages = Array.isArray(request.messages) && request.messages.length > 0;
    if (!hasPrompt && !hasMessages) {
        throw new GatewayClientError("invalid_request", "InferenceRequest requires either a non-empty prompt or messages array", { provider: request.provider, model: request.model });
    }
    if (request.timeoutMs !== undefined && (!Number.isFinite(request.timeoutMs) || request.timeoutMs <= 0)) {
        throw new GatewayClientError("invalid_request", "InferenceRequest.timeoutMs must be a positive finite number", { provider: request.provider, model: request.model });
    }
}
export function contentToPlainText(content) {
    if (typeof content === "string") {
        return content;
    }
    return content
        .map((part) => {
        if (part.type === "text") {
            return part.text;
        }
        if (part.type === "tool_result") {
            return part.content;
        }
        return `[image: ${part.url}]`;
    })
        .join("\n");
}
export function normalizeMessages(request) {
    const systemParts = [];
    if (request.system && request.system.trim().length > 0) {
        systemParts.push(request.system);
    }
    const messages = [];
    if (request.messages && request.messages.length > 0) {
        for (const message of request.messages) {
            if (message.role === "system") {
                const text = contentToPlainText(message.content);
                if (text.length > 0) {
                    systemParts.push(text);
                }
            }
            else {
                messages.push(message);
            }
        }
    }
    if (typeof request.prompt === "string" && request.prompt.length > 0) {
        messages.push({ role: "user", content: request.prompt });
    }
    return {
        ...(systemParts.length > 0 ? { system: systemParts.join("\n\n") } : {}),
        messages,
    };
}
export function buildSinglePrompt(request) {
    const { system, messages } = normalizeMessages(request);
    if (messages.length === 1 && messages[0]?.role === "user" && !system) {
        return contentToPlainText(messages[0].content);
    }
    const sections = [];
    if (system) {
        sections.push(`System:\n${system}`);
    }
    for (const msg of messages) {
        const label = msg.role.charAt(0).toUpperCase() + msg.role.slice(1);
        sections.push(`${label}:\n${contentToPlainText(msg.content)}`);
    }
    return sections.join("\n\n");
}
export function safeParseJson(jsonText) {
    try {
        return JSON.parse(jsonText);
    }
    catch {
        return undefined;
    }
}
//# sourceMappingURL=messages.js.map