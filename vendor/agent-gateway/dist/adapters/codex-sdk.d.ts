import type { AuthMode, ClockFn, GatewayAdapter, InferenceRequest, ProviderId } from "../contract.js";
import { type StreamEvent } from "../events.js";
export interface CodexThreadRunStreamedResult {
    readonly events: AsyncIterable<Record<string, unknown>>;
}
export interface CodexThread {
    runStreamed(input: string, turnOptions?: Record<string, unknown>): Promise<CodexThreadRunStreamedResult> | CodexThreadRunStreamedResult;
}
export interface CodexClientLike {
    startThread(options?: Record<string, unknown>): CodexThread;
}
export interface CodexSdkModule {
    readonly Codex: new (options?: Record<string, unknown>) => CodexClientLike;
}
export interface CodexSdkAdapterOptions {
    /** Injectable SDK module loader for deterministic tests. */
    readonly loadSdk?: () => Promise<CodexSdkModule>;
    /** Direct injectable Codex factory (shorthand for loadSdk). */
    readonly createCodex?: () => CodexClientLike | Promise<CodexClientLike>;
    /** Default options passed to `new Codex(options)`. */
    readonly codexOptions?: Readonly<Record<string, unknown>>;
    /** Default options passed to `codex.startThread(options)`. */
    readonly defaultThreadOptions?: Readonly<Record<string, unknown>>;
    /** Injectable clock for deterministic timing tests. */
    readonly clock?: ClockFn;
}
/**
 * Official TypeScript SDK adapter for OpenAI Codex via @openai/codex-sdk.
 * Never shells out to the `codex` CLI binary.
 */
export declare class CodexSdkAdapter implements GatewayAdapter {
    readonly name = "codex-sdk";
    readonly supportedProviders: readonly ProviderId[];
    readonly supportedAuthModes: readonly AuthMode[];
    private readonly options;
    constructor(options?: CodexSdkAdapterOptions);
    private resolveCodex;
    stream(request: InferenceRequest): AsyncIterable<StreamEvent>;
}
//# sourceMappingURL=codex-sdk.d.ts.map