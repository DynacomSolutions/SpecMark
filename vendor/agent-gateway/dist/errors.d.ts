import type { ProviderId } from "./contract.js";
export type GatewayErrorCode = "oauth_direct_http_forbidden" | "cancelled" | "timeout" | "rate_limited" | "overload" | "auth_failed" | "provider_unavailable" | "invalid_request" | "upstream_error";
export interface GatewayClientErrorOptions {
    readonly provider?: ProviderId | string;
    readonly model?: string;
    readonly statusCode?: number;
    readonly retryable?: boolean;
    readonly cause?: unknown;
}
export declare class GatewayClientError extends Error {
    readonly code: GatewayErrorCode;
    readonly provider?: ProviderId | string;
    readonly model?: string;
    readonly statusCode?: number;
    readonly retryable: boolean;
    constructor(code: GatewayErrorCode, message: string, options?: GatewayClientErrorOptions);
}
export declare function isGatewayClientError(value: unknown): value is GatewayClientError;
export declare function classifyHttpStatus(status: number): GatewayErrorCode;
/**
 * Expands raw secret values (such as API keys and auth headers) to also include
 * bare tokens extracted from `Bearer <X>`, `Basic <X>` (plus decoded credentials),
 * and `Token <X>` header values.
 */
export declare function collectSecretsWithBareTokens(rawValues: readonly (string | undefined)[]): string[];
/**
 * Redacts credentials, URL userinfo/query, and explicit secret values from error text.
 */
export declare function redactSecrets(text: string, extraSecrets?: readonly (string | undefined)[]): string;
export declare function normalizeError(error: unknown, context?: {
    readonly provider?: ProviderId | string;
    readonly model?: string;
    readonly fallbackCode?: GatewayErrorCode;
    readonly secrets?: readonly (string | undefined)[];
}): GatewayClientError;
//# sourceMappingURL=errors.d.ts.map