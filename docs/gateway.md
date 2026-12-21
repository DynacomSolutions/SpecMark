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

The public catalogue contains model IDs, labels, provider labels, configured tariffs, effort suggestions and route step IDs. The adapter uses `upstreamModel` as the wire model name, with `id` as its default. Use unique IDs. Each step must reference a direct model in the array. The first step receives the prompt. Each subsequent step receives the prompt and the previous answer for review.

## Protocols and settings

| Protocol | Request path after the version | Settings |
| --- | --- | --- |
| `chat-completions` | `/chat/completions` | The default protocol. Supports streamed output, buffered output and JSON object requests. |
| `responses` | `/responses` | Sends list-shaped input with storage disabled. Supports streamed output, buffered output where available, JSON object requests and optional reasoning summaries. |
| `anthropic-messages` | `/messages` | Supports streamed and buffered output. Supply a positive `maxTokens` in the model configuration or run settings. |
| `gemini-generate-content` | `/models/<model>:generateContent` or `/models/<model>:streamGenerateContent?alt=sse` | Accepts `v1` or `v1beta` routes. Supports JSON output and numeric thinking budgets or named thinking levels. |

Set `instructions` to supply Responses instructions or the first Messages system block. Use `streamOnly` for upstreams that require streaming. Set `allowTemperature` or `allowMaxTokens` to false to omit fields the selected model rejects. When the run omits a setting, the server uses the model's `temperature`, `maxTokens` or `effort` default if configured. Use `effortMap` to translate a shared effort value per model. A null mapping omits the provider setting.

The adapter emits answer text, explicit public summaries and tool names with call IDs when available. It discards private thought fields, tool arguments and provider error bodies. The gateway adapter rejects redirects before any second request can send credentials.

Set the optional `inputUsdPerMillion` and `outputUsdPerMillion` fields for flat tariff estimates. A gateway-reported cost takes precedence. Anthropic input counts include cache creation and cache reads. Gemini counts include reported tool-use prompt tokens and thinking tokens. Missing usage, cost or streamed time to first answer token appears as null. A route total for a usage or cost field requires a value from every step.

Run the offline contract tests with `node --test test/gateway*.test.js`.
