# SpecMark

SpecMark is a public workspace for comparing model answers and orchestration recipes. It includes seven synthetic benchmark scenarios, deterministic checks, replay data, live gateway runs, run history, and human review.

## Run locally

Requirements are Node.js 22.16 or newer and npm. Install the locked dependencies, then start the Node server.

```sh
npm ci
npm start
```

Open <http://127.0.0.1:4173>. The default mode is a local replay. It uses fictional model names and synthetic metrics, calls no provider, and stores replay history in browser local storage. `npm test` runs local tests only. It does not make paid model requests.

Run `npm run check` for syntax checks and the local test suite.

## Live gateway run

The browser never receives gateway credentials. Configure the Node server with a gateway URL, key, and at least one direct model. Use synthetic placeholders while testing configuration.

```sh
SPECMARK_GATEWAY_URL='https://gateway.example.invalid/v1' \
SPECMARK_GATEWAY_KEY='synthetic-placeholder' \
SPECMARK_MODELS='[{"id":"starter","label":"Starter","provider":"Example"}]' \
npm start
```

The placeholder endpoint cannot complete a model request. Replace it and the key with values supplied by an authorised gateway. The server accepts a routed model when `SPECMARK_MODELS` includes a route with `steps` that reference direct model IDs.

Live runs use `POST /api/runs`, stream gateway output through the server, and save run events and results. Use the History view to reopen a saved run. The Review action stores a score, reviewer name or alias, and a reason. See [docs/configuration.md](docs/configuration.md) and [docs/api.md](docs/api.md) for configuration and endpoints.

## Scope and caveats

The shipped UI supports seven versioned scenarios, replay and live runs, independent model lanes, configured routes, automated checks, provisional scores, manual scoring for edited prompts or unsupported evidence, persistence, and review records. It does not provide user authentication, provider billing, or a sandbox for arbitrary tool execution. Gateway access and deployment controls remain operator responsibilities.

The benchmark contract is in [docs/benchmark-plan.md](docs/benchmark-plan.md). Scenario details, score weights, and shipped versus planned capabilities are in [docs/benchmark-catalog.md](docs/benchmark-catalog.md).

## Public-data rule

Use invented entities and synthetic prompts, fixtures, screenshots, and exports. Never commit keys, credentials, private URLs, customer content, private source code, or raw provider headers.
