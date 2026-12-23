import type { AuthMode, ClockFn, GatewayAdapter, InferenceRequest, ProviderId } from "../contract.js";
import { type StreamEvent } from "../events.js";
import { type ModelPricing } from "../internal/usage.js";
export type HttpProtocolDialect = "openai" | "anthropic" | "gemini";
export interface HttpProviderEndpointConfig {
    readonly baseUrl?: string;
    readonly apiKey?: string;
    readonly dialect?: HttpProtocolDialect;
    readonly headers?: Readonly<Record<string, string>>;
    readonly credentialType?: "api_key" | "local" | "none" | "oauth" | string;
    readonly anthropicVersion?: string;
}
export interface HttpApiAdapterOptions {
    /** Per-provider endpoint & API key configuration. */
    readonly providers?: Partial<Record<ProviderId, HttpProviderEndpointConfig>>;
    /** Optional default endpoint config when not specified per provider. */
    readonly defaultBaseUrl?: string;
    readonly defaultApiKey?: string;
    readonly defaultDialect?: HttpProtocolDialect;
    readonly defaultHeaders?: Readonly<Record<string, string>>;
    /** Optional per-model pricing map for costUsdMicros calculation. */
    readonly pricing?: Readonly<Record<string, ModelPricing>>;
    /**
     * DANGEROUS OVERRIDE: Allows direct HTTP requests with OAuth tokens or authMode "oauth".
     * Default: false (hard P0 OAuth guard active).
     */
    readonly unsafeAllowOAuthDirectHttp?: boolean;
    /**
     * Allow per-request `adapterOptions.baseUrl` overrides (default: false).
     * Even when true, configured API keys are never forwarded to a different origin,
     * and cloud metadata hosts are blocked.
     */
    readonly allowPerRequestBaseUrl?: boolean;
    /** Maximum bytes allowed for a single SSE line (default: 1 MiB). */
    readonly maxLineBytes?: number;
    /** Maximum bytes allowed for a single SSE event payload (default: 4 MiB). */
    readonly maxEventBytes?: number;
    /** Maximum bytes read from an HTTP error response body (default: 8 KiB). */
    readonly maxErrorBodyBytes?: number;
    /** Injectable fetch implementation for deterministic unit tests. */
    readonly fetch?: typeof globalThis.fetch;
    /** Injectable clock for deterministic timing tests. */
    readonly clock?: ClockFn;
}
/**
 * Direct HTTP adapter for paid API keys and local/self-hosted endpoints ONLY.
 * Enforces the hard P0 OAuth guard rejecting OAuth credentials or authMode: "oauth".
 */
export declare class HttpApiAdapter implements GatewayAdapter {
    readonly name = "http-api";
    readonly supportedProviders: readonly ProviderId[];
    readonly supportedAuthModes: readonly AuthMode[];
    private readonly options;
    constructor(options?: HttpApiAdapterOptions);
    private resolveEndpoint;
    private buildRequest;
    stream(request: InferenceRequest): AsyncIterable<StreamEvent>;
}
//# sourceMappingURL=http-api.d.ts.map