# SpecMark

SpecMark is a public workspace for repeatable model benchmarks and orchestration experiments.

The initial prototype shows the complete baseline flow with anonymised fixture data.

1. Write or paste a benchmark prompt.
2. Select model lanes with the same scenario and acceptance criteria.
3. Run independent lanes in parallel.
4. Inspect subtasks, reasoning excerpts, tool events, usage, cost, latency, and errors.
5. Review a transparent scorecard against the acceptance criteria.

## Run locally

The prototype uses no build dependency or secret.

```sh
python3 -m http.server 4173
```

Open `http://localhost:4173`.

Use `npm run check` to run the JavaScript syntax check.

## Scope

The current UI uses fictional fixture events. It does not call a model gateway, persist run data, or expose a deployment endpoint. The gateway adapter and private-network deployment are the next implementation slice. The benchmark contract is in [docs/benchmark-plan.md](docs/benchmark-plan.md).

The verified benchmark catalogue defines scenarios BM-01 through BM-07, scoring gates, and telemetry requirements. Read the full specification in [docs/benchmark-catalog.md](docs/benchmark-catalog.md).

## Public-data rule

Keep prompts, fixtures, screenshots, and run exports anonymised. Never commit keys, private URLs, customer content, source code from private projects, or raw provider headers.
