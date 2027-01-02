# Runtime configuration

The Node server reads environment variables at startup. Inject credentials through the server environment. Keep them out of browser code, build arguments and logs.

## Local development

Use Node.js 22.16 or newer and npm. Run `npm ci` and `npm start`, then open <http://127.0.0.1:4173>. Without a valid gateway configuration, replay is available and `/readyz` returns HTTP 503.

SQLite is the local default for live run storage. The default file is `$XDG_STATE_HOME/specmark/runs.sqlite`, or `$HOME/.local/state/specmark/runs.sqlite` when `XDG_STATE_HOME` is absent. Use `SPECMARK_DB_PATH` for a private file outside the checkout.

## Server settings

| Variable | Purpose |
| --- | --- |
| `HOST` | Bind address for both listeners. Defaults to `127.0.0.1`. |
| `PORT` | Application HTTP port. Defaults to `4173`. |
| `NODE_ENV` | Set to `production` to require PostgreSQL with verified TLS and an HTTPS browser origin. |
| `SPECMARK_ORIGIN` | Exact browser origin, including scheme and any non-default port. Exclude paths, queries and fragments. |
| `SPECMARK_DATABASE_URL` | PostgreSQL connection URL for run persistence. |
| `SPECMARK_DB_PATH` | Private SQLite file path for local persistence. |
| `SPECMARK_METRICS_PORT` | Optional second HTTP port for Prometheus metrics. Without it, the application listener serves `/metrics`. |
| `SPECMARK_GATEWAY_URL` | Trusted HTTPS gateway origin or base URL. The legacy Chat Completions configuration includes `/v1`. |
| `SPECMARK_GATEWAY_KEY` | Default server-only bearer token. Use the raw token value. |
| `SPECMARK_GATEWAY_KEY_<ALIAS>` | Server-only bearer token for a direct model's credential alias. |
| `SPECMARK_GATEWAY_PROJECT` | Gateway project label. Required for app-prefixed model routes. |
| `SPECMARK_MODELS` | JSON array of direct models and optional ordered routes. |
| `SPECMARK_MAX_REQUEST_BYTES` | Optional positive integer JSON request-body limit in bytes. Defaults to `8388608` (8 MiB). Maximum is Node.js `buffer.constants.MAX_STRING_LENGTH`. |
| `SPECMARK_SAMPLE_MS` | Optional positive resource sampling interval in milliseconds. Start and stop samples are captured by default. |
| `SPECMARK_STORAGE_PATH` | Optional filesystem path for footprint sampling. |
| `SPECMARK_STORAGE_USD_GIB_HOUR` | Optional non-negative storage tariff for estimates. |

See the [resource metrics reference](resource-metrics.md) for sampling and the [archive reference](archives.md) for optional private object storage.

## Production transport

Terminate browser HTTPS at a trusted proxy. Forward to the application's HTTP listener and preserve the configured host. Origin checks restrict requests. Use an access-control layer for authentication.

Set `SPECMARK_DATABASE_URL` to a PostgreSQL URL with a TCP host, `sslmode=verify-full` and `sslrootcert` pointing to a readable CA certificate file. The database certificate must match the configured host.

Set `SPECMARK_METRICS_PORT` to move `/metrics` to the separate listener. Restrict that port to monitoring clients. Keep `/healthz` and `/readyz` on the application listener. Read [private deployment](deployment.md) for packaging and operation.

## Models and routes

A direct model has an `id`, `label` and `provider`. A route's `steps` reference direct model IDs in order. Each step receives the shared task. Later steps also receive the preceding answer as a draft.

SpecMark supports Chat Completions, Responses, Messages and Gemini Generate Content. Configure defaults and allowed effort values for each direct model. Use `effortMap` for provider-specific values. A route advertises the union of its steps' effort choices. The setup dialog lists advertised choices, accepts free text when choices are unspecified and hides effort when the list is empty. A route step that cannot apply the selected effort uses its configured default, if present.

The setup dialog saves settings per selected model or route. The gateway applies temperature, output limits and effort according to each model's capabilities. Deadline and spend limits cover the lane. A timeout limits each step. The spend stop checks known cost between requests, so one request can exceed the limit.

Configure tariffs for token buckets to estimate cost when the gateway supplies no charge. Missing usage or tariffs can leave the total unknown. The [gateway reference](gateway.md) covers configuration examples, capabilities, clarifications and cost accounting.
