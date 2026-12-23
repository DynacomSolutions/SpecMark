import type { AuthMode, ClockFn, GatewayAdapter, InferenceRequest, ProviderId } from "../contract.js";
import { type StreamEvent } from "../events.js";
import { type SpawnFn } from "../internal/cli-process.js";
export interface AgyCliAdapterOptions {
    /** Path or binary name for unmodified `agy` CLI (default: "agy"). */
    readonly binary?: string;
    /** Extra CLI arguments prepended to argv array. */
    readonly extraArgs?: readonly string[];
    /** Working directory for the child process. */
    readonly cwd?: string;
    /** Optional environment overrides merged over a minimal safe base environment. */
    readonly env?: NodeJS.ProcessEnv;
    /** Inherit full process.env instead of the minimal safe allowlist (default: false). */
    readonly inheritProcessEnv?: boolean;
    /** Grace period in ms between SIGTERM and SIGKILL on abort. */
    readonly killGraceMs?: number;
    /** Maximum stdout line size in bytes (default: 1 MiB). */
    readonly maxLineBytes?: number;
    /** Maximum captured stderr size in bytes (default: 64 KiB). */
    readonly maxStderrBytes?: number;
    /** Injectable spawn implementation for deterministic tests. */
    readonly spawn?: SpawnFn;
    /** Injectable clock for deterministic timing tests. */
    readonly clock?: ClockFn;
}
/**
 * Unmodified official `agy` CLI adapter using child_process.spawn with argv array only.
 * Zero shell interpolation (`shell: false`).
 */
export declare class AgyCliAdapter implements GatewayAdapter {
    readonly name = "agy-cli";
    readonly supportedProviders: readonly ProviderId[];
    readonly supportedAuthModes: readonly AuthMode[];
    private readonly options;
    constructor(options?: AgyCliAdapterOptions);
    buildArgs(request: InferenceRequest): readonly string[];
    stream(request: InferenceRequest): AsyncIterable<StreamEvent>;
}
//# sourceMappingURL=agy-cli.d.ts.map