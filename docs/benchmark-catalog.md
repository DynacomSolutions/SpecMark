# SpecMark benchmark catalogue

This catalogue describes the seven scenarios shipped in the public application. All prompts, entities, datasets, and replay traces are synthetic. Do not add credentials, private URLs, customer content, private source code, or raw provider headers.

## Common contract

Each scenario is version `1` and has four acceptance criteria. The evaluator returns a score from 0 to 100 when it has enough evidence. The score combines quality, criteria coverage, and efficiency using the weights in the table below. A hard-gate failure applies the scenario's configured score ceiling. The result also records criterion evidence and a score basis.

| Score basis | Meaning |
| --- | --- |
| `full` | Quality, coverage, and efficiency evidence is available. |
| `quality-coverage` | Automated quality and coverage are available, but cost or resource evidence is missing. |
| `manual` | Evidence is unavailable or the prompt was edited, so a reviewer must score it. |

A human reviewer can replace a lane score after entering a reviewer name or alias and a reason. Replay metrics are illustrative. They are not provider measurements.

## Shipped scenarios

| ID | Title | Acceptance focus | Weights Q/C/E | Gate ceiling |
| --- | --- | --- | --- | --- |
| `BM-01` | Assistant brief and patch | Options and trade-offs, a dependency-free Markdown table helper, four stated risks, and a traceable recommendation. | 0.45 / 0.35 / 0.20 | 60 |
| `BM-02` | Review seeded defects | Finds five known defects, gives triggers and fixes, and avoids two clean decoy hunks. | 0.50 / 0.30 / 0.20 | 60 |
| `BM-03` | Plan decomposition and estimation | Produces an acyclic task graph, calibrated P50/P90 estimates, verification and rollback controls, and four ordered migration stages. | 0.45 / 0.35 / 0.20 | 60 |
| `BM-04` | Zero-downtime rollout audit | Reviews compatible schema changes, warm probes, SIGTERM draining, router retries, and coordinated route, watchdog, and alert changes. | 0.45 / 0.35 / 0.20 | 50 |
| `BM-05` | Parallel orchestration isolation | Schedules synthetic work across isolated lanes, preserves dependencies, handles one retry, prevents collisions, and cleans scratch state. | 0.45 / 0.30 / 0.25 | 60 |
| `BM-06` | Temporal anchoring and windows | Uses the injected UTC anchor, applies ICT and UK date rules, reports exact remaining windows, and excludes stale records. | 0.50 / 0.35 / 0.15 | 60 |
| `BM-07` | End-to-end resource envelope | Reports digest, OOM status, memory, CPU and I/O pressure, network and latency evidence, and scratch cleanup with provenance. | 0.35 / 0.25 / 0.40 | 50 |

The source scenario modules define the exact prompts, criterion labels, budgets, deterministic checks, and replay examples. The application loads them at startup. A run records the scenario version so later edits do not change an existing result.

## Evidence and execution modes

Replay mode runs without a gateway and uses local synthetic outputs and metrics. Live mode sends model requests through the server-side gateway. The browser does not call providers directly. A configured route is an ordered list of direct models. Routes are shipped for prompt-and-draft flows, while general lead-and-worker graphs and learned routing are planned.

BM-01 through BM-06 can produce automated checks from a model response. Some checks become provisional when required cost or resource fields are absent. BM-07 uses a supplied pre-recorded resource trace. It must label replayed evidence and send unsupported live claims to manual review.

## Telemetry and persistence

Live runs persist an initial snapshot, append-only redacted events, lane results, metrics, and review records. SQLite is the local default. PostgreSQL is available through `SPECMARK_DATABASE_URL`. Optional resource samples support efficiency reporting. Provider credentials and sensitive headers remain server-side and are redacted before event persistence.

The public application does not ship user authentication, provider billing reconciliation, arbitrary tool execution, sandboxed runner pods, or object-store fixture management. Those are future deployment or research work, not catalogue guarantees.

## Privacy boundary

Keep benchmark prompts and exports anonymised. Do not use real customer data or private project material. Treat origin checks as request scoping only. They do not authenticate users. Use an access-controlled private network for live gateway runs.
