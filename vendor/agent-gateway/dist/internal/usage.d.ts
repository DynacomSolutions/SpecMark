import type { UsageMetrics } from "../contract.js";
export interface ModelPricing {
    readonly inputPerMillionUsd: number;
    readonly outputPerMillionUsd: number;
    readonly reasoningPerMillionUsd?: number;
    readonly cacheReadPerMillionUsd?: number;
    readonly cacheWritePerMillionUsd?: number;
}
export declare function emptyUsage(): UsageMetrics;
export declare function mergeUsage(base: UsageMetrics, patch: Partial<UsageMetrics>): UsageMetrics;
export declare function usdToMicros(usd: number): number;
export declare function computeCostUsdMicros(usage: UsageMetrics, pricing?: ModelPricing): number;
//# sourceMappingURL=usage.d.ts.map