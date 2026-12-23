# Model gateway and official SDK/CLI runners

SpecMark is an abstract benchmark harness. It uses the official TypeScript SDKs (`@anthropic-ai/claude-agent-sdk` and `@openai/codex-sdk`) for `claude` and `codex` lanes, and the unmodified `agy -p` CLI for `gemini` lanes. It refuses raw HTTP calls on those OAuth-backed lanes by default. Direct HTTP protocols (`chat-completions`, `responses`, `anthropic-messages`, `gemini-generate-content`) remain available strictly for genuine billed API-key or self-hosted/local endpoints.

| Variable | Value |
| --- | --- |
| `SPECMARK_CLAUDE_BIN` | Optional path override (`pathToClaudeCodeExecutable`) for `@anthropic-ai/claude-agent-sdk`. Omit to use the SDK's bundled executable. |
| `SPECMARK_CODEX_BIN` | Optional path override (`codexPathOverride`) for `@openai/codex-sdk`. Omit to use the SDK's bundled executable. |
| `SPECMARK_AGY_BIN` | Path to the official `agy` CLI binary (default `agy`). |
| `SPECMARK_CLI_PROVIDERS` | Optional comma-separated list of CLI providers (`claude,codex,gemini`) to register locally without an HTTP gateway URL. |
| `SPECMARK_GATEWAY_URL` | Trusted HTTPS origin or base URL for direct API-key or self-hosted/local HTTP endpoints. |
| `SPECMARK_GATEWAY_PROJECT` | Project label for `X-AIS-Project`, such as `ExampleOrg/BenchmarkProject`. Required for app-prefixed HTTP paths. The server also accepts `AIS_PROJECT_HEADER_VALUE` as a fallback. |
| `SPECMARK_GATEWAY_KEY` | Default bearer key for direct HTTP models without a credential alias. |
| `SPECMARK_GATEWAY_KEY_<ALIAS>` | Bearer key for models that specify that alias. Aliases start with an uppercase letter and contain uppercase letters, digits or underscores. |
| `SPECMARK_DIRECT_API_KEY_<PROVIDER>` | Set to `1` or `true` (or set `directApiKey: true` on a model entry) only when routing `claude`, `codex` or `gemini` to a genuine billed API-key HTTP endpoint. |
| `SPECMARK_MODELS` | JSON array of direct models and ordered routes. |

Use the raw token value for each key. A direct model's `route` is a base path on the trusted origin. The adapter appends the protocol endpoint to this path.

For an AIS Codex Responses app, set `route` to `/gateway/<app>`. The adapter sends `POST /gateway/<app>/responses`. Chat Completions, Messages and Gemini app routes include the API version in the configured base path.

A direct model inherits the URL's path when it omits `route`. For a legacy Chat Completions setup, use a versioned `SPECMARK_GATEWAY_URL` such as `https://gateway.example/v1`, the default key and model IDs. A separate Responses gateway that requires `/v1/responses` can also use a base path ending in `/v1`. The adapter uses the configured path for a single request.

## Example model configuration

Set `SPECMARK_GATEWAY_URL` to `https://gateway.example/gateway`. Use separate server secrets for the `WRITER`, `REVIEWER` and `GENERATOR` aliases.

```json
[
  {
    "id": "writer",
    "label": "Writer",
    "provider": "OpenAI",
    "protocol": "responses",
    "route": "/gateway/example-writer",
    "upstreamModel": "imaginary-writer-v2",
    "credential": "WRITER",
    "instructions": "Answer the benchmark question.",
    "streamOnly": true,
    "allowTemperature": false,
    "allowMaxTokens": false,
    "reasoningSummaries": true,
    "efforts": ["low", "high"],
    "modes": ["fast"],
    "modeMap": { "fast": "imaginary-writer-v2-fast" }
  },
  {
    "id": "reviewer",
    "label": "Reviewer",
    "provider": "Anthropic",
    "protocol": "anthropic-messages",
    "route": "/gateway/example-reviewer/v1",
    "upstreamModel": "imaginary-reviewer-v3",
    "credential": "REVIEWER",
    "instructions": "Use the required first system instruction for this gateway app.",
    "maxTokens": 2048
  },
  {
    "id": "generator",
    "label": "Generator",
    "provider": "Gemini",
    "protocol": "gemini-generate-content",
    "route": "/gateway/example-generator/v1beta",
    "upstreamModel": "imaginary-generator-v4",
    "credential": "GENERATOR",
    "effortMap": { "low": "LOW", "high": "HIGH" }
  },
  {
    "id": "draft-review",
    "label": "Draft then review",
    "steps": ["writer", "reviewer"]
  }
]
```

The public catalogue contains model IDs, labels, provider labels, tariffs, effort choices and route step IDs. The adapter uses `upstreamModel` as the wire model name, with `id` as its default. Use unique IDs. Each step must reference a direct model in the array. The first step receives the prompt. Each subsequent step receives the prompt and the redacted previous answer for review.

## Protocols and settings

| Protocol | Transport | Settings |
| --- | --- | --- |
| `claude-cli` (`claude-sdk`) | Official `@anthropic-ai/claude-agent-sdk` (`query(...)` with `tools: []`, `permissionMode: 'dontAsk'`, `maxTurns: 1`, `persistSession: false`, `includePartialMessages: true`) | Default for `claude`. Streams real-time thinking, text deltas, usage and cost. Never issues raw HTTP calls. |
| `codex-cli` (`codex-sdk`) | Official `@openai/codex-sdk` (`new Codex(...)` -> `startThread(...)` -> `runStreamed(...)` with `sandboxMode: 'read-only'`, `approvalPolicy: 'never'`, `skipGitRepoCheck: true`) | Default for `codex`. Streams reasoning, text deltas and usage. Never sets `service_tier` to `fast`. |
| `agy-cli` | Unmodified `agy -p --output-format stream-json --disable-slash-commands` | Default for `gemini`. Strips `AGY_LLM_GATEWAY_URL`, `AGY_ACP_ENABLE_GATEWAY_AUTH` and all proxy variables. |
| `chat-completions` | HTTP `/chat/completions` | Default for non-OAuth HTTP endpoints. Supports streamed output, buffered output and JSON object requests. |
| `responses` | HTTP `/responses` | Reserved for genuine billed API-key or self-hosted/local endpoints. Sends list-shaped input with storage disabled. |
| `anthropic-messages` | HTTP `/messages` | Reserved for genuine billed API-key or self-hosted/local endpoints. Supply a positive `maxTokens` in the model configuration or run settings. |
| `gemini-generate-content` | HTTP `/models/<model>:generateContent` or `:streamGenerateContent?alt=sse` | Reserved for genuine billed API-key or self-hosted/local endpoints. Accepts `v1` or `v1beta` routes. |

Set `instructions` to supply Responses instructions or the first Messages system block. Use `streamOnly` for upstreams that require streaming. Set `allowTemperature` or `allowMaxTokens` to false to omit fields the selected model rejects. When the run omits a setting, the server uses the model's `temperature`, `maxTokens` or `effort` default if configured.

Set `efforts` to list the accepted effort settings. Use `effortMap` to translate those settings to wire values per model. When only `effortMap` is present, its keys define the choices. A null mapping omits the provider setting. Set `allowEffort` to false for a model that rejects effort.

Set `modes` only for provider-backed model variations. A string `modeMap` value selects an explicit upstream model ID in the provider's existing `model` field. Existing string mappings remain supported.

Fast transport is a separate opt-in mapping. For Responses use `{ "serviceTier": "fast" }` or `{ "serviceTier": "priority" }`. For Anthropic Messages use `{ "speed": "fast" }`. The gateway sends these fields only for the selected mode. It records the provider's reported `service_tier` or `usage.speed` separately. A native Fast mapping needs a confirmed provider entitlement and a route that forwards the field. The configuration stays disabled when the protocol, path or mapping is invalid.

The supported mapping chart is:

| Protocol | `modeMap.fast` | Request field | Reported field |
| --- | --- | --- | --- |
| Responses | `{ "serviceTier": "fast" }` or `{ "serviceTier": "priority" }` | `service_tier` | `service_tier` |
| Anthropic Messages | `{ "speed": "fast" }` | `speed` | `usage.speed` |

`ultracode`, `ultrafast` and other unverified variants are not native mappings. They remain available only when an explicit string upstream model map is supplied. They are never converted into a reasoning effort. `settings.mode` selects one advertised mode. Omit it to use the configured default model. Unknown modes and missing mappings fail closed. Routes advertise only modes supported by every direct step.

The catalogue advertises the union of named effort choices across the route's steps. A step that cannot apply the shared effort uses its configured default if available. Legacy direct Chat Completions models accept a supplied effort without a list. Set `allowEffort` to true to allow direct pass-through on other models without a list or map. These direct models omit `efforts` from the catalogue. An empty array means the model or route has no named choices.

## Clarification protocol v1

Pass `questionMode: 'ask'` or `questionMode: 'auto'` to `gateway.run`. Omit the option to use the original request and streaming protocol.

Each provider prompt includes the versioned mode instructions. Both modes tell models to resolve ordinary ambiguities with reasonable assumptions and follow the requested answer format. They permit assumption notes where the answer schema allows them. The instructions prohibit approval requests, credential requests and external actions.

In ask mode, a model can use this response when an essential detail requires clarification.

```json
{"specmark_question":1,"text":"Which region should the plan cover?"}
```

The envelope uses the exact prefix `{"specmark_question":1,` and a non-empty JSON string in the `text` field. The parser permits JSON whitespace outside the object and between tokens after the prefix. Extra keys, fences and prose disqualify the envelope. Ordinary question marks are part of the answer. Streaming holds potential envelope fragments and emits ordinary text as soon as the gateway can rule out a question.

Supply `onQuestion({ text, modelId, step }) => Promise<string>` in ask mode to receive the redacted question. The step number starts at one. When the callback returns its answer, the gateway redacts it and resumes the same model and step. The continuation includes the original task, route draft when present and the clarification exchange. Later route steps also receive earlier answers. The wait pauses the route deadline and step timeout and adds no score latency. The run's abort signal ends the gateway wait. The caller owns the question and answer journal.

Auto mode instructs every step to proceed independently. If a model still sends an envelope, the gateway emits `question.auto_resolved` with its safe text, model ID, step and attempt. The next request directs the same model to resolve the issue itself and complete the task. Another envelope stops the step with `QUESTION_STALLED`. Auto mode uses no answer callback.

The gateway stops repeated questions and checks the remaining time and spend before asking or continuing. A step with a route deadline or step timeout can ask further distinct questions within its active-time budget. When neither time limit applies, the continuation directs the model to finish with the supplied clarification. A further question returns `QUESTION_STALLED`. A missing callback, unavailable answer or blank answer yields `QUESTION_UNAVAILABLE`.

## Usage and spend

`inputTokens` includes the input buckets, and `outputTokens` includes reported reasoning tokens. The gateway also records `uncachedInputTokens`, `cacheReadTokens`, `cacheWriteTokens` and `reasoningTokens`. Missing counts and time to first streamed answer token appear as null. Cache counts in Chat Completions, Responses and Gemini are part of the prompt total. The gateway adds the separate Messages cache counts and Gemini tool-use prompt tokens to their input totals. Gemini candidates and thoughts contribute to the output total.

Use `inputUsdPerMillion` for uncached input, `cacheReadUsdPerMillion` for cache reads and `cacheWriteUsdPerMillion` for cache writes. Use `outputUsdPerMillion` for output. If configured, `reasoningUsdPerMillion` applies to the reported reasoning portion at its own rate. Otherwise the output tariff covers reasoning. When the provider omits cache detail, the estimate uses the available input split. A reported nonzero cache bucket needs its own tariff for a complete estimate. Native Fast requests do not apply the standard tariff estimate because Fast can carry a provider surcharge. Use a provider-reported charge when available.

`costUsd` is nullable. A gateway-reported charge takes precedence over an estimate. `costBasis` is `gateway_reported`, `tariff_estimate`, `mixed` for a route with both, or null. `knownCostUsd` includes the charges and priced usage available from each attempt, including failed attempts. It is null when there is no priced usage. `partialUsage` indicates a missing input, output or cost total. For a partial total, display `knownCostUsd` as a subtotal and use `costBasis` to distinguish an estimate from a reported charge.

## Attempt metadata and limits

`metrics.models` contains completed steps. On failure, `error.metrics.failedStep` contains the failed attempt if a request began. Use the step's `id` for the selected catalogue model. `requestedModel` and `forwardedModel` record the wire request. `responseModel` is nullable and comes from the provider body when supplied. `modelSource` records `response_body`, `stream_start` or `missing`. Metrics include `appliedEffort` and `effectiveSettings` for the options the gateway resolved at each step.

When clarification is enabled, `metrics.attempts` lists actual requests in chronological order. Entries contain model identity, step, attempt and the outcome `question`, `completed` or `failed`, with usage and available failure metadata. Each completed-step total includes its question attempts. Route totals include every attempt, including charges before cancellation or a later failure. The gateway emits one `agent.started` event for the step and one `agent.completed` event when it has an answer. Question envelopes produce no answer deltas.

Supply `timeoutMs` for a per-step limit, or set it on a direct model. The shorter model or run limit applies. `deadlineMs` covers the whole lane and reduces the time available to each step. The gateway has no default timeout. A caller abort remains a cancellation. A configured timeout sets `failureKind: "timeout"` and `timeoutScope` to `step` or `route`.

`maxCostUsd` checks known spend after each request. The gateway stops before another request once spend reaches the cap. It reports a budget failure if measured spend exceeds the cap. A request can already have incurred charges before usage becomes available, and some charges may be unknown. This cap cannot guarantee a provider billing limit.

Gateway errors include `failureKind` and `retryable`. HTTP failures also include a numeric `status` and nullable `retryAfterMs`. A rate limit is `rate_limited`. The gateway returns request failures to the caller, which can use the metadata to decide whether a new attempt fits the remaining budget.

The adapter emits answer text, explicit public summaries and tool names with call IDs when available. It discards private reasoning, tool arguments, provider error bodies and request identifiers. The gateway redacts all configured key values, including inactive aliases, before it emits text or metadata. It rejects redirects before a second request can send credentials.

Run the offline contract tests with `node --test test/gateway*.test.js`.
