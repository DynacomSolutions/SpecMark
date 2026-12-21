# HTTP API

The server exposes a same-origin JSON API. Browser requests must include `Origin` on write requests. Configure `SPECMARK_ORIGIN` for a non-local deployment.

## Service status

`GET /healthz` returns `{ "alive": true }` while the process can answer requests.

`GET /readyz` returns `{ "ready": true }` with HTTP 200 when the gateway is configured and the process accepts new runs. It returns HTTP 503 while unconfigured or draining.

`GET /metrics` returns Prometheus text with active run, lane outcome, memory, and CPU counters.

## Configuration

`GET /api/config` returns the public model catalogue.

```json
{
  "configured": true,
  "models": [
    { "id": "writer", "label": "Writer", "provider": "Gateway" },
    { "id": "reviewer", "label": "Reviewer", "provider": "Gateway" },
    { "id": "draft-review", "label": "Draft and review", "provider": "Route", "steps": ["writer", "reviewer"] }
  ]
}
```

Credentials and private gateway metadata never appear in this response.

## Runs

`POST /api/runs` accepts `scenarioId`, `modelIds`, and optional `scenarioVersion`, `prompt`, `settings`, and `anchorUtc`. The server returns HTTP 202 with the queued run snapshot.

| Setting | Accepted value |
| --- | --- |
| `temperature` | A finite, non-negative number. |
| `effort` | A non-empty string. Where a model advertises `efforts`, use one of those values. |
| `maxTokens` | A positive integer. |
| `deadlineMs` | A positive integer in milliseconds, up to 2,147,483,647. This applies to the full lane. |
| `timeoutMs` | A positive integer in milliseconds, up to 2,147,483,647. This applies to each step. |
| `maxCostUsd` | A finite, positive number in USD. The gateway checks spending as costs become available. |
| `byModel` | An optional object keyed by selected model IDs. Each entry overrides the shared settings for that lane using the six scalar fields above. |

All selected lanes share the prompt and run concurrently. Each route runs its configured steps in order. The saved snapshot records the scenario version, prompt and hash, model data, shared and per-model settings, and UTC anchor.

`GET /api/runs` lists run summaries. It does not return prompts or outputs.

`GET /api/runs/:id` returns the saved snapshot and ordered event history. Events contain a gap-free `sequence`, `occurredAt`, and `runId`.

`POST /api/runs/:id/cancel` accepts `{}`. Cancellation is idempotent, preserves partial output, and waits for the active worker to write its terminal event.

Run status is `queued`, `running`, `completed`, `partial`, `failed`, or `cancelled`. A lane status is `queued`, `running`, `completed`, `failed`, or `cancelled`.

Lane metrics include gateway usage, timings, and cost details when available. `costUsd` is null when the full cost is unknown. `knownCostUsd` gives the known portion, or null when no cost is known.

A gateway failure can provide `lane.failure` with `failureKind`, optional HTTP `status`, and optional `retryAfterMs` or other retry and timeout metadata. The same fields appear on the lane outcome event. When the gateway identifies a failed step, the snapshot records it under `lane.metrics.failedStep` and the journal includes an `agent.failed` event.

## Reviews

`POST /api/runs/:id/reviews` accepts either of these request forms.

| Form | JSON fields |
| --- | --- |
| Criterion ratings | `modelId`, `reviewer`, `reason`, `ratings`, and `blind: true`. Include every criterion ID from the saved run in `ratings`, each with an integer from 1 to 5. |
| Legacy score | `modelId`, `reviewer`, `reason`, and a numerical `score` from 0 to 100. |

Reviews apply only to completed lanes in a finished run. The API uses the supplied reviewer name and requires no reviewer login. Each entry is appended to the event history. The response lists all reviews with their individual scores and the previous displayed score.

The score for a criterion review is `25 × (mean rating − 1)`, with equal weight for each criterion. The server uses the latest criterion review from each distinct reviewer name, after trimming whitespace and ignoring case. It reports the median as `lane.reviewedScore`. `lane.reviewSummary` reports `median`, `spread` (highest minus lowest score), and `reviewerCount`. A lane with only legacy scores uses its latest legacy score.

Custom prompts leave checks and automated scores unset for human review. Built-in prompts can receive a provisional quality and coverage score when efficiency data is incomplete. The saved automated evaluation and gate result remain available throughout review.

## Errors

Errors use a JSON object such as `{ "error": "Not found." }`. The API rejects unsupported fields, malformed UTF-8 JSON, oversized bodies, cross-origin requests, and credentials in prompts or review text.
