# Runtime configuration

The Node server reads environment variables at startup. Keep gateway keys and database credentials on the server. Never place them in browser code, build arguments, or logs.

## Local development

Use Node.js 22.16 or newer and npm.

```sh
npm ci
npm run check
npm start
```

Open [http://127.0.0.1:4173](http://127.0.0.1:4173). Without a valid gateway configuration, the server still serves replay mode but live runs are disabled and `/readyz` returns `503`.

When `SPECMARK_DATABASE_URL` is absent, the server persists live runs in SQLite. The default file is `$XDG_STATE_HOME/specmark/runs.sqlite`, or `$HOME/.local/state/specmark/runs.sqlite` when `XDG_STATE_HOME` is absent. Set `SPECMARK_DB_PATH` to a private file outside the checkout. In production, set `SPECMARK_DATABASE_URL` to a PostgreSQL URL.

## Server settings

| Variable | Purpose |
| --- | --- |
| `HOST` | Bind address. Defaults to `127.0.0.1`. |
| `PORT` | HTTP port. Defaults to `4173`. |
| `NODE_ENV` | Set to `production` for a production process. Production requires PostgreSQL and an HTTPS origin. |
| `SPECMARK_ORIGIN` | Exact browser origin, including scheme and port. It must not include a path, query, or fragment. |
| `SPECMARK_DATABASE_URL` | PostgreSQL connection URL for live run persistence. |
| `SPECMARK_DB_PATH` | Private SQLite file path for local persistence. |
| `SPECMARK_GATEWAY_URL` | HTTPS gateway base URL ending in `/v1`. The server appends the provider endpoint. |
| `SPECMARK_GATEWAY_KEY` | Server-only bearer key without the `Bearer` prefix. |
| `SPECMARK_GATEWAY_PROJECT` | Optional gateway project path when the gateway requires one. |
| `SPECMARK_MODELS` | JSON array of direct models and optional routes. |
| `SPECMARK_MAX_REQUEST_BYTES` | Optional positive JSON request-body limit. |
| `SPECMARK_SAMPLE_MS` | Optional positive resource sampling interval. |
| `SPECMARK_STORAGE_USD_GIB_HOUR` | Optional non-negative storage price used for estimates. |

Origin checks restrict browser requests to the configured origin or local hosts. They do not authenticate users. Put the service behind an access-controlled private network before live use.

## Models and routes

A direct model needs an `id`, `label`, and `provider`. A route has `steps` containing direct model IDs. The following example uses synthetic placeholders.

```sh
SPECMARK_GATEWAY_URL='https://gateway.example.invalid/v1' \
SPECMARK_GATEWAY_KEY='synthetic-placeholder' \
SPECMARK_MODELS='[{"id":"starter","label":"Starter","provider":"Example"},{"id":"review","label":"Review","provider":"Example"},{"id":"starter-review","label":"Starter then review","provider":"Route","steps":["starter","review"]}]' \
npm start
```

Select `starter` for a single-model run or `starter-review` for a routed run. The route sends the shared prompt to the first step and gives the next step the draft. A route cannot reference another route.

Add numeric `inputUsdPerMillion` and `outputUsdPerMillion` fields to direct models when you want estimated cost in the run record. Missing rates leave cost unknown. The application does not contact a provider during replay or local tests.
