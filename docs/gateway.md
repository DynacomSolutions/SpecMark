# Model gateway

SpecMark reads gateway configuration from the server environment. Give each provider its dedicated app path and inject its bearer key from the server secret manager.

| Variable | Value |
| --- | --- |
| `SPECMARK_GATEWAY_URL` | Trusted HTTPS origin or base URL. Each request uses this origin. |
| `SPECMARK_GATEWAY_PROJECT` | Project label for `X-AIS-Project`, such as `ExampleOrg/BenchmarkProject`. Required for app-prefixed paths. The server also accepts `AIS_PROJECT_HEADER_VALUE` as a fallback. |
| `SPECMARK_GATEWAY_KEY` | Default bearer key for direct models without a credential alias. |
| `SPECMARK_GATEWAY_KEY_<ALIAS>` | Bearer key for models that specify that alias. Aliases start with an uppercase letter and contain uppercase letters, digits or underscores. A missing alias key disables live runs. |
| `SPECMARK_MODELS` | JSON array of direct models and ordered routes. |

Use the raw token value for each key. A direct model's `route` is a path on the trusted origin, including the gateway prefix, app name and API version. Use paths such as `/gateway/example-writer/v1`.

For a legacy Chat Completions setup, use a versioned `SPECMARK_GATEWAY_URL` such as `https://gateway.example/v1`, the default key and model IDs. A direct model inherits the URL's path when it omits `route`.

## Example model configuration

Set `SPECMARK_GATEWAY_URL` to `https://gateway.example/gateway`. Use separate server secrets for the `WRITER`, `REVIEWER` and `GENERATOR` aliases.

```json
[
  {
    "id": "writer",
    "label": "Writer",
    "provider": "OpenAI",
    "protocol": "responses",
    "route": "/gateway/example-writer/v1",
    "upstreamModel": "imaginary-writer-v2",
    "credential": "WRITER",
    "instructions": "Answer the benchmark question.",
    "streamOnly": true,
    "allowTemperature": false,
    "allowMaxTokens": false,
    "reasoningSummaries": true,
    "efforts": ["low", "high"]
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

| Protocol | Request path after the version | Settings |
| --- | --- | --- |
| `chat-completions` | `/chat/completions` | The default protocol. Supports streamed output, buffered output and JSON object requests. |
| `responses` | `/responses` | Sends list-shaped input with storage disabled. Supports streamed output, buffered output where available, JSON object requests and optional reasoning summaries. |
| `anthropic-messages` | `/messages` | Supports streamed and buffered output. Supply a positive `maxTokens` in the model configuration or run settings. |
| `gemini-generate-content` | `/models/<model>:generateContent` or `/models/<model>:streamGenerateContent?alt=sse` | Accepts `v1` or `v1beta` routes. Supports JSON output and numeric thinking budgets or named thinking levels. |

Set `instructions` to supply Responses instructions or the first Messages system block. Use `streamOnly` for upstreams that require streaming. Set `allowTemperature` or `allowMaxTokens` to false to omit fields the selected model rejects. When the run omits a setting, the server uses the model's `temperature`, `maxTokens` or `effort` default if configured.

Set `efforts` to list the accepted effort settings. Use `effortMap` to translate those settings to wire values per model. When only `effortMap` is present, its keys define the choices. A null mapping omits the provider setting. Set `allowEffort` to false for a model that rejects effort.

The catalogue advertises the union of named effort choices across the route's steps. A step that cannot apply the shared effort uses its configured default if available. Legacy direct Chat Completions models accept a supplied effort without a list. Set `allowEffort` to true to allow direct pass-through on other models without a list or map. These direct models omit `efforts` from the catalogue. An empty array means the model or route has no named choices.

## Usage and spend

`inputTokens` includes the input buckets, and `outputTokens` includes reported reasoning tokens. The gateway also records `uncachedInputTokens`, `cacheReadTokens`, `cacheWriteTokens` and `reasoningTokens`. Missing counts and time to first streamed answer token appear as null. Cache counts in Chat Completions, Responses and Gemini are part of the prompt total. The gateway adds the separate Messages cache counts and Gemini tool-use prompt tokens to their input totals. Gemini candidates and thoughts contribute to the output total.

Use `inputUsdPerMillion` for uncached input, `cacheReadUsdPerMillion` for cache reads and `cacheWriteUsdPerMillion` for cache writes. Use `outputUsdPerMillion` for output. If configured, `reasoningUsdPerMillion` applies to the reported reasoning portion at its own rate. Otherwise the output tariff covers reasoning. When the provider omits cache detail, the estimate uses the available input split. A reported nonzero cache bucket needs its own tariff for a complete estimate.

`costUsd` is nullable. A gateway-reported charge takes precedence over an estimate. `costBasis` is `gateway_reported`, `tariff_estimate`, `mixed` for a route with both, or null. `knownCostUsd` includes the charges and priced usage available from each attempt, including failed attempts. It is null when there is no priced usage. `partialUsage` indicates a missing input, output or cost total. For a partial total, display `knownCostUsd` as a subtotal and use `costBasis` to distinguish an estimate from a reported charge.

## Attempt metadata and limits

`metrics.models` contains completed steps. On failure, `error.metrics.failedStep` contains the failed attempt if a request began. Use the step's `id` for the selected catalogue model. `requestedModel` and `forwardedModel` record the wire request. `responseModel` is nullable and comes from the provider body when supplied. `modelSource` records `response_body`, `stream_start` or `missing`. Metrics include `appliedEffort` and `effectiveSettings` for the options the gateway resolved at each step.

Supply `timeoutMs` for a per-step limit, or set it on a direct model. The shorter model or run limit applies. `deadlineMs` covers the whole lane and reduces the time available to each step. The gateway has no default timeout. A caller abort remains a cancellation. A configured timeout sets `failureKind: "timeout"` and `timeoutScope` to `step` or `route`.

`maxCostUsd` checks known spend after each request. The gateway stops before the next step once spend reaches the cap. It reports a budget failure if measured spend exceeds the cap. A request can already have incurred charges before usage becomes available, and some charges may be unknown. This cap cannot guarantee a provider billing limit.

Gateway errors include `failureKind` and `retryable`. HTTP failures also include a numeric `status` and nullable `retryAfterMs`. A rate limit is `rate_limited`. The gateway never retries a request automatically. Callers can use the metadata when deciding whether a new attempt fits the remaining budget.

The adapter emits answer text, explicit public summaries and tool names with call IDs when available. It discards private reasoning, tool arguments, provider error bodies and request identifiers. The gateway redacts all configured key values, including inactive aliases, before it emits text or metadata. It rejects redirects before a second request can send credentials.

Run the offline contract tests with `node --test test/gateway*.test.js`.
