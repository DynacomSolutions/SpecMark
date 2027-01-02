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

`POST /api/runs` accepts `scenarioId`, `modelIds`, and optional `scenarioVersion`, `prompt`, `settings`, `anchorUtc`, `questionMode`, and `partIds`. `questionMode` is `ask` for human questions or `auto` for gateway self-resolution. If omitted, the direct baseline protocol remains active. The server returns HTTP 202 with the queued run snapshot.

Use `partIds` to select benchmark tasks by their registered criterion IDs. The array must contain at least one distinct ID from that benchmark. Omit it or supply all IDs for the original full benchmark. For a strict subset, the server builds the focused prompt and records `scenario.partIds` and `scenario.criteria` in catalogue order. An explicit `prompt` that differs from that generated prompt requires human scoring. Task selection applies to all lanes independently of question mode and per-model settings.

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

`GET /api/runs` returns a paginated object `{ "runs": [...], "nextCursor": string | null }` of summary-only run records ordered by `createdAt DESC, id DESC`. It does not return prompts, outputs, or event histories. Optional query parameters: `limit` (integer from `1` to `50`, default `50`) and `cursor` (opaque keyset cursor returned as `nextCursor` by the previous page). Invalid `limit`, `cursor`, or unsupported query parameters return HTTP 400.

`GET /api/runs/:id` returns the saved snapshot and ordered event history. Events contain a gap-free `sequence`, `occurredAt`, and `runId`.

`POST /api/runs/:id/cancel` accepts `{}`. Cancellation is idempotent, preserves partial output, and waits for the active worker to write its terminal event.

`GET /api/runs/:id` returns `pendingQuestions` as an array. Each pending entry has `id`, `laneId`, `modelId`, `step`, `text`, `scope`, `askedAt`, and `blocking`. The server derives `scope` from the configured route. It uses `main` for a direct model or first step and `subagent` for a later routed step. Steps in a route run in sequence. A pending question blocks its lane while other available lanes continue.

Submit an answer using `POST /api/runs/:id/answers` with `{ "questionId": "...", "answer": "..." }`. The server rejects blank answers and detected credentials. It applies the first accepted answer to matching questions in the same run, including simultaneous questions. The response contains the updated run. A response of HTTP 409 means the question is closed.

The journal records `question.asked`, `question.answered`, and `question.cancelled`. An ask event records `concurrentLaneIds` and `runBlocked` at the time of the request. Automatic recovery records `question.auto_resolved` and does not create a pending question.

Page reloads and requests to a different instance use the same journal. The original run worker applies answers and cancellations and acknowledges them before the API returns HTTP 200. If the worker cannot acknowledge a request, the API returns HTTP 503. A stopped worker cannot resume its gateway session. The server does not replay inference after process loss. A graceful drain cancels interactive work that waits for an answer.

Run status is `queued`, `running`, `completed`, `partial`, `failed`, or `cancelled`. A lane status is `queued`, `running`, `completed`, `failed`, or `cancelled`.

Lane metrics include gateway usage, timings, and cost details when available. `costUsd` is null when the full cost is unknown. `knownCostUsd` gives the known portion, or null when no cost is known. Gateway latency and inference budgets exclude human pauses.

Each run and lane exposes `wallMs`, `humanWaitMs`, and `activeMs`. Active time is wall time minus human wait. Run-wide wait measures intervals when all available lanes wait. Overlapping waits count once. The server updates these values on read while work is active and freezes each lane's timings when that lane finishes.

A gateway failure can provide `lane.failure` with `failureKind`, optional HTTP `status`, and optional `retryAfterMs` or other retry and timeout metadata. The same fields appear on the lane outcome event. When the gateway identifies a failed step, the snapshot records it under `lane.metrics.failedStep` and the journal includes an `agent.failed` event.

## Reviews

`POST /api/runs/:id/reviews` accepts either of these request forms.

| Form | JSON fields |
| --- | --- |
| Criterion ratings | `modelId`, `reviewer`, optional `reason`, `ratings`, and an explicit `blind` boolean. Classic scenarios require `true`. Use `false` only to score a visible product with a saved `reviewCriteria` rubric. Include every criterion ID from the saved run in `ratings`, each with an integer from 1 to 5. A sparse optional `notes` object may contain non-empty text keyed by reviewed criterion ID. |
| Legacy score | `modelId`, `reviewer`, `reason`, and a numerical `score` from 0 to 100. |

Reviews apply only to completed lanes in a finished run. The API uses the supplied reviewer name and requires no reviewer login. Each entry is appended to the event history. The response lists all reviews with their individual scores and the previous displayed score. New scenarios can provide `reviewCriteria` with short labels and concrete descriptions. Scoring uses `reviewCriteria` when present and falls back to `criteria` for classic scenarios. Visible and blind reviews record the review type separately. Both count towards the latest score per reviewer. Criterion notes remain in the review response and are excluded from prompts, archives, and diagnostics.

The score for a criterion review is `25 × (mean rating − 1)`, with equal weight for each criterion. The server uses the latest criterion review from each distinct reviewer name, after trimming whitespace and ignoring case. It reports the median as `lane.reviewedScore`. `lane.reviewSummary` reports `median`, `spread` (highest minus lowest score), and `reviewerCount`. A lane with only legacy scores uses its latest legacy score.

Custom prompts leave checks and automated scores unset for human review. Built-in prompts can receive a provisional quality and coverage score when efficiency data is incomplete. The saved automated evaluation and gate result remain available throughout review.

Focused runs use only the selected criteria for automated checks and blind ratings. The `focused` automated score uses quality and coverage. Focused evaluations leave the full gate and clean first-pass status unset.

## Errors

Errors use a JSON object such as `{ "error": "Not found." }`. The API rejects unsupported fields, malformed UTF-8 JSON, oversized bodies, cross-origin requests, and credentials in prompts or review text.
