import { createEventFactory } from "../events.js";
import { createRequestAbortController } from "../internal/abort.js";
import { streamCliProcess, validateCliRequestArgs, } from "../internal/cli-process.js";
import { buildSinglePrompt, validateInferenceRequest, } from "../internal/messages.js";
/**
 * Unmodified official `grok` CLI adapter using child_process.spawn with argv array only.
 * Zero shell interpolation (`shell: false`).
 */
export class GrokCliAdapter {
    name = "grok-cli";
    supportedProviders = ["grok"];
    supportedAuthModes = ["cli"];
    options;
    constructor(options = {}) {
        this.options = options;
    }
    buildArgs(request) {
        const { model, reasoningEffort, maxTokens } = validateCliRequestArgs(request);
        const args = [
            ...(this.options.extraArgs ?? []),
            "--model",
            model,
            "--stream",
            "--output-format",
            "jsonl",
        ];
        if (reasoningEffort !== undefined) {
            args.push("--reasoning-effort", reasoningEffort);
        }
        if (maxTokens !== undefined) {
            args.push("--max-tokens", String(maxTokens));
        }
        return args;
    }
    async *stream(request) {
        validateInferenceRequest(request);
        const events = createEventFactory(request.provider, request.model, this.options.clock);
        const managedAbort = createRequestAbortController(request.signal, request.timeoutMs);
        try {
            const prompt = buildSinglePrompt(request);
            const argv = this.buildArgs(request);
            yield* streamCliProcess({
                binary: this.options.binary ?? "grok",
                argv,
                stdinText: prompt,
                cwd: this.options.cwd,
                env: this.options.env,
                inheritProcessEnv: this.options.inheritProcessEnv,
                killGraceMs: this.options.killGraceMs,
                maxLineBytes: this.options.maxLineBytes,
                maxStderrBytes: this.options.maxStderrBytes,
                spawn: this.options.spawn,
                provider: request.provider,
                model: request.model,
                authMode: "cli",
                requestId: request.metadata?.requestId,
                events,
                managedAbort,
            });
        }
        finally {
            managedAbort.cleanup();
        }
    }
}
//# sourceMappingURL=grok-cli.js.map