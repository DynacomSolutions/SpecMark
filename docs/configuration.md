# Runtime configuration

SpecMark reads environment variables when the server starts. Keep credentials in the server's secret manager. Never include them in browser code, image layers, build arguments or logs.

## Local development

Use Node.js 24 LTS with npm. From the repository root, run these commands in a clean shell without production credentials.

```sh
npm ci --ignore-scripts
npm run check
npm start
```

Open [the local workspace](http://127.0.0.1:4173). Without a gateway configuration, live runs are unavailable. The application can still serve the UI. The readiness probe returns HTTP 503 in this state.

Local development uses SQLite when `SPECMARK_DATABASE_URL` is absent. The default file is `$XDG_STATE_HOME/specmark/runs.sqlite`. If `XDG_STATE_HOME` is absent, the server uses `$HOME/.local/state` as the base directory.

Use `SPECMARK_DB_PATH` to choose a private file outside the checkout. Its parent directory must permit SQLite journal writes. Keep database files and exports out of version control.

## Service settings

| Variable | Purpose |
| --- | --- |
| `HOST` | Bind address. The local default is `127.0.0.1`. The image uses `0.0.0.0` inside its private network. |
| `PORT` | HTTP listener port. The default is `4173`. |
| `NODE_ENV` | The image sets `production`. In this mode the service requires PostgreSQL. |
| `SPECMARK_ORIGIN` | Exact browser origin, including scheme and any non-default port. Use HTTPS in production. Omit paths, credentials, query strings and fragments. Without this setting, the API accepts local hosts only. |
| `SPECMARK_DATABASE_URL` | Private PostgreSQL connection URL. Use a dedicated role on the shared engine and verify the server certificate. |
| `SPECMARK_MAX_REQUEST_BYTES` | Optional positive integer limit for JSON request bodies. Set it to match the ingress policy and available memory. The upper bound is Node's `buffer.constants.MAX_STRING_LENGTH`. |
| `SPECMARK_GATEWAY_URL` | HTTPS base URL ending in `/v1`. The adapter appends `/chat/completions`. |
| `SPECMARK_GATEWAY_KEY` | Dedicated bearer key for the permitted models. Supply the key without the bearer prefix. |
| `SPECMARK_MODELS` | JSON array of permitted models and routes. The UI receives model identifiers, labels, providers, rates and route steps. |
| `SPECMARK_SAMPLE_MS` | Optional positive sampling interval in milliseconds. Omit it for start and stop samples only. |
| `SPECMARK_STORAGE_USD_GIB_HOUR` | Optional non-negative price in USD per GiB-hour. Leave it unset when the price is unknown. |

Use a [private deployment](deployment.md) for live benchmarks. Origin checks limit browser requests. They do not authenticate users.

## Model selection and routing

The following JSON shows the shape of `SPECMARK_MODELS`. Replace the illustrative direct model IDs with identifiers authorised by your gateway.

```json
[
  { "id": "writer", "label": "Writer", "provider": "Gateway" },
  { "id": "reviewer", "label": "Reviewer", "provider": "Gateway" },
  {
    "id": "draft-review",
    "label": "Draft and review",
    "provider": "Route",
    "steps": ["writer", "reviewer"]
  }
]
```

Use distinct IDs. Each step must reference a direct model in the same array. The writer receives the shared prompt. The reviewer receives that prompt and the draft. Selecting the two direct models separately runs them independently.

For estimated cost, add numeric `inputUsdPerMillion` and `outputUsdPerMillion` rates to each direct model. Use the prices for the exact model version. A gateway cost takes precedence over an estimate. Verify model access with an anonymised run before recording a baseline.

See [resource metrics](resource-metrics.md) for sample sources and units. The counters describe the runner's environment. The storage estimate does not include database indexes, backups or replication.
