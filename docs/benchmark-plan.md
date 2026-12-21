# SpecMark benchmark plan

SpecMark is a public, anonymised workspace for comparing model answers and orchestration recipes through a server-side model gateway.

## Shipped baseline

The shipped application provides seven versioned scenarios, a shared prompt, selected independent model lanes, configured routes, replay and live events, automated acceptance checks, scorecards, run persistence, and human review. Replay is the default when no gateway is configured. Replay data is fictional and uses synthetic metrics.

Each run pins a scenario version, UTC anchor, prompt hash, model IDs, settings, event sequence, lane outputs, metrics, criterion results, and review records. The server stores live runs in SQLite by default or PostgreSQL when `SPECMARK_DATABASE_URL` is set. Sample runs and sample reviews stay in browser local storage.

## Scenario catalogue

The seven shipped scenarios are listed in [docs/benchmark-catalog.md](benchmark-catalog.md). They cover assistant work, seeded defect review, planning and estimation, rollout safety, parallel isolation, temporal anchoring, and resource-envelope reporting. Each scenario has four acceptance criteria and a deterministic evaluator. BM-07 evaluates supplied replay evidence and requires manual review for unsupported live claims.

## Scoring

Scenario weights are part of each scenario version. Most scenarios use quality, coverage, and efficiency dimensions. The evaluator reports `full` when all efficiency evidence is available, `quality-coverage` when cost or resource evidence is missing, and `manual` when automated evidence is unavailable or the prompt was edited. Gate failures apply the scenario gate ceiling. A human review can record a replacement score only with a reviewer and reason.

The score is a benchmark aid. It is not a provider grade, a billing record, or a guarantee of production performance.

## Orchestration and routing

Independent lanes receive the same prompt. A configured route passes a draft through its ordered direct-model steps. The shipped UI records route events and displays the resulting transcript. Broader lead-and-worker graphs, learned routing, sandboxed tool execution, and autonomous escalation remain planned work.

## Privacy and security

- Use fictional organisations, synthetic datasets, and anonymised prompts.
- Keep keys, credentials, private URLs, customer data, private source code, and raw provider headers out of the repository and run exports.
- Gateway calls and redaction run on the server. Browser code receives configured model metadata, not gateway keys.
- Origin checks limit browser requests, but they do not authenticate users. Use a private network and an access-control layer for live deployments.
- Do not treat replay metrics as provider measurements. Label replayed or unsupported evidence in reports.

## Planned work

Future work may add richer orchestration graphs, export formats, provider-specific billing reconciliation, authenticated users, and sandboxed runner workloads. These capabilities are not part of the shipped baseline.
