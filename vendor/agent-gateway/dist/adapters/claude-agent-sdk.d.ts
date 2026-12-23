import type { AuthMode, ClockFn, GatewayAdapter, InferenceRequest, ProviderId } from "../contract.js";
import { type StreamEvent } from "../events.js";
export interface ClaudeAgentSdkQueryParams {
    readonly prompt: string;
    readonly options?: Record<string, unknown>;
}
export interface ClaudeAgentSdkStream extends AsyncIterable<Record<string, unknown>> {
    interrupt?: () => Promise<void> | void;
    close?: () => Promise<void> | void;
}
export interface ClaudeAgentSdkModule {
    readonly query: (params: ClaudeAgentSdkQueryParams) => ClaudeAgentSdkStream;
}
export interface ClaudeAgentSdkAdapterOptions {
    /** Injectable SDK module loader for deterministic tests or custom bundling. */
    readonly loadSdk?: () => Promise<ClaudeAgentSdkModule>;
    /** Direct injectable query function (shorthand for loadSdk). */
    readonly query?: (params: ClaudeAgentSdkQueryParams) => ClaudeAgentSdkStream;
    /** Default options forwarded to @anthropic-ai/claude-agent-sdk query(). */
    readonly defaultQueryOptions?: Readonly<Record<string, unknown>>;
    /** Injectable clock for deterministic timing tests. */
    readonly clock?: ClockFn;
}
/**
 * Official TypeScript SDK adapter for Anthropic Claude via @anthropic-ai/claude-agent-sdk.
 * Never shells out to `claude -p`.
 */
export declare class ClaudeAgentSdkAdapter implements GatewayAdapter {
    readonly name = "claude-agent-sdk";
    readonly supportedProviders: readonly ProviderId[];
    readonly supportedAuthModes: readonly AuthMode[];
    private readonly options;
    constructor(options?: ClaudeAgentSdkAdapterOptions);
    private resolveSdk;
    stream(request: InferenceRequest): AsyncIterable<StreamEvent>;
}
//# sourceMappingURL=claude-agent-sdk.d.ts.map