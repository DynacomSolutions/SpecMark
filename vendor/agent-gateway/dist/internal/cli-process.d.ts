import { type ChildProcessWithoutNullStreams, type SpawnOptionsWithoutStdio } from "node:child_process";
import type { InferenceRequest, ProviderId } from "../contract.js";
import type { EventFactory, StreamEvent } from "../events.js";
import type { ManagedAbortController } from "./abort.js";
export type SpawnFn = (command: string, args: readonly string[], options: SpawnOptionsWithoutStdio) => ChildProcessWithoutNullStreams;
export interface CliStreamOptions {
    readonly binary: string;
    readonly argv: readonly string[];
    readonly stdinText?: string;
    readonly cwd?: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly inheritProcessEnv?: boolean;
    readonly killGraceMs?: number;
    readonly maxLineBytes?: number;
    readonly maxStderrBytes?: number;
    readonly spawn?: SpawnFn;
    readonly provider: ProviderId;
    readonly model: string;
    readonly authMode?: "cli";
    readonly requestId?: string;
    readonly events: EventFactory;
    readonly managedAbort: ManagedAbortController;
}
export declare const ALLOWED_CLI_REASONING_EFFORTS: Set<string>;
/**
 * Validates CLI request arguments (`model`, `reasoningEffort`, `maxTokens`)
 * to prevent flag injection or malformed numeric parameters.
 */
export declare function validateCliRequestArgs(request: InferenceRequest): {
    readonly model: string;
    readonly reasoningEffort?: string;
    readonly maxTokens?: number;
};
export declare function streamCliProcess(opts: CliStreamOptions): AsyncGenerator<StreamEvent, void, undefined>;
//# sourceMappingURL=cli-process.d.ts.map