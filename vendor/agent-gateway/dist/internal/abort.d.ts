import type { ProviderId } from "../contract.js";
import { GatewayClientError } from "../errors.js";
export interface ManagedAbortController {
    readonly controller: AbortController;
    readonly signal: AbortSignal;
    readonly isTimedOut: () => boolean;
    readonly isCancelled: () => boolean;
    toError(provider?: ProviderId | string, model?: string): GatewayClientError;
    cleanup(): void;
}
export declare function createRequestAbortController(externalSignal?: AbortSignal, timeoutMs?: number): ManagedAbortController;
//# sourceMappingURL=abort.d.ts.map