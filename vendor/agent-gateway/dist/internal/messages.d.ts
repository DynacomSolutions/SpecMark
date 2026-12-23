import type { InferenceMessage, InferenceRequest, MessageContentPart } from "../contract.js";
export declare function isRetiredProvider(provider: string): boolean;
export declare function validateInferenceRequest(request: InferenceRequest): void;
export declare function contentToPlainText(content: string | readonly MessageContentPart[]): string;
export declare function normalizeMessages(request: InferenceRequest): {
    readonly system?: string;
    readonly messages: readonly InferenceMessage[];
};
export declare function buildSinglePrompt(request: InferenceRequest): string;
export declare function safeParseJson(jsonText: string): unknown;
//# sourceMappingURL=messages.d.ts.map