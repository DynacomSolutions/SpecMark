# SpecMark benchmark plan

SpecMark is a public, anonymised workspace for comparing model answers and orchestration recipes through model gateway.

## Baseline release

The first release supports one prompt, a selected set of independent model lanes, live run events, acceptance checks, a final scorecard, and a saved run record. The UI may use fixture events while the gateway adapter is implemented. Fixture data must remain fictional and contain no customer names, source code, credentials, or internal URLs.

### Baseline scenario: product brief review

**Prompt**

> Review this anonymised product brief and propose three implementation options. Explain the key trade-offs, identify risks, and recommend one option against the acceptance criteria.

**Acceptance criteria**

1. Names at least three viable options.
2. States concrete trade-offs for each option.
3. Addresses every supplied risk.
4. Makes a recommendation that is traceable to the criteria.

**Default lanes**

- Claude Opus 5.5
- GPT-6 Astra
- Gemini Helium
- Gemini Neon

All lanes receive the same prompt, scenario version, criteria, and run settings. A lane record includes model identity, provider, configuration, prompt hash, event sequence, output, input tokens, output tokens, estimated cost, latency, retries, errors, and criterion results.

## Scoring

Each lane receives a 0–100 score with a stored explanation for every criterion.

- Decision quality 45%: correctness, useful trade-offs, and recommendation strength.
- Criteria coverage 35%: explicit evidence for every acceptance criterion.
- Efficiency 20%: normalised quality per token and estimated cost, with a latency tie-break.

The overall run score is the weighted mean of lane scores. Human review can override a score, but the override must include a reason and reviewer identity.

## Orchestration scenarios

1. **Independent baseline**. Fan the same prompt to selected models in parallel.
2. **Lead and workers**. A lead creates subtasks, assigns workers, and merges results.
3. **Router comparison**. Compare a fixed route against a learned or rule-based route using identical inputs.
4. **Critic loop**. Draft with one model, critique with a second, then revise with the first.
5. **Escalation route**. Start with a lower-cost model and escalate only when a criterion fails or confidence is low.
6. **Consensus route**. Collect independent answers, then ask a synthesis model to resolve disagreement.

Every orchestration scenario defines its graph, model settings, dispatch policy, stop condition, retry policy, acceptance criteria, and scoring weights before a run starts.

## Event contract

The gateway adapter emits append-only events. Recommended event kinds are `run.started`, `plan.created`, `lane.queued`, `lane.started`, `tool.called`, `tool.completed`, `output.delta`, `usage.recorded`, `criterion.checked`, `lane.failed`, `lane.retried`, `lane.completed`, `summary.delta`, and `run.completed`.

Each event carries `runId`, `laneId` when relevant, monotonic `sequence`, `occurredAt`, and a redacted payload. The server stores provider request IDs separately from the public run record. Secrets and raw provider headers never enter the run record.

## Privacy and safety

- Prompts and fixtures use invented entities and generic descriptions.
- The public repository contains no gateway keys, internal hostnames, customer data, or private report extracts.
- Logs redact prompt content when a run is marked private and always redact credentials.
- Model names are configuration data. They are not hard-coded into scoring logic.
- The deployment will sit behind a private network boundary and use model gateway with a dedicated least-privilege key. Deployment wiring is intentionally outside this initial static prototype.

## Next implementation slices

1. Replace fixture events with a server-side model-gateway adapter.
2. Persist scenario versions, run events, lane results, and score explanations.
3. Add a scenario editor and routing graph view.
4. Add exportable JSON and CSV benchmark reports.
5. Add human review, pairwise comparison, and regression thresholds.
