import { type AgyCliAdapterOptions } from "./adapters/agy-cli.js";
import { type ClaudeAgentSdkAdapterOptions } from "./adapters/claude-agent-sdk.js";
import { type CodexSdkAdapterOptions } from "./adapters/codex-sdk.js";
import { type GrokCliAdapterOptions } from "./adapters/grok-cli.js";
import { type HttpApiAdapterOptions } from "./adapters/http-api.js";
import type { ClockFn, GatewayAdapter, InferenceRequest, InferenceResponse, RequestMetadata } from "./contract.js";
import type { StreamEvent } from "./events.js";
export interface AgentGatewayClientConfig {
    /** Custom adapters evaluated before built-in adapters. */
    readonly adapters?: readonly GatewayAdapter[];
    /** Configuration for the built-in Claude Agent SDK adapter. */
    readonly claude?: ClaudeAgentSdkAdapterOptions;
    /** Configuration for the built-in Codex SDK adapter. */
    readonly codex?: CodexSdkAdapterOptions;
    /** Configuration for the built-in Agy CLI adapter. */
    readonly agy?: AgyCliAdapterOptions;
    /** Configuration for the built-in Grok CLI adapter. */
    readonly grok?: GrokCliAdapterOptions;
    /** Configuration for the built-in direct HTTP API adapter (paid API keys & local only). */
    readonly http?: HttpApiAdapterOptions;
    /** Default attribution metadata merged into every request. */
    readonly defaultMetadata?: RequestMetadata;
    /** Injectable clock for deterministic timing in tests. */
    readonly clock?: ClockFn;
}
export interface AgentGatewayClient {
    readonly adapters: readonly GatewayAdapter[];
    resolveAdapter(request: InferenceRequest): GatewayAdapter;
    stream(request: InferenceRequest): AsyncIterable<StreamEvent>;
    generate(request: InferenceRequest): Promise<InferenceResponse>;
}
export declare function collectInferenceResponse(request: InferenceRequest, stream: AsyncIterable<StreamEvent>, clock?: ClockFn): Promise<InferenceResponse>;
export declare function createAgentGatewayClient(config?: AgentGatewayClientConfig): AgentGatewayClient;
//# sourceMappingURL=client.d.ts.map