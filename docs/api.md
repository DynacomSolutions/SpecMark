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

`POST /api/runs` accepts a JSON object with `scenarioId`, `modelIds`, and optional `scenarioVersion`, `prompt`, `settings`, and `anchorUtc`. `settings` supports `temperature`, `effort`, and `maxTokens`. The server returns HTTP 202 with the queued run snapshot.

All selected lanes share the prompt and run concurrently. Each route runs its configured steps in order. The saved snapshot includes the scenario version, prompt and hash, model data, settings, and UTC anchor.

`GET /api/runs` lists run summaries. It does not return prompts or outputs.

`GET /api/runs/:id` returns the saved snapshot and ordered event history. Events contain a gap-free `sequence`, `occurredAt`, and `runId`.

`POST /api/runs/:id/cancel` accepts `{}`. Cancellation is idempotent, preserves partial output, and waits for the active worker to write its terminal event.

Run status is `queued`, `running`, `completed`, `partial`, `failed`, or `cancelled`. A lane status is `queued`, `running`, `completed`, `failed`, or `cancelled`.

## Reviews

`POST /api/runs/:id/reviews` accepts `modelId`, `score`, `reason`, and `reviewer`. `score` is between 0 and 100. Reviews apply only to completed lanes in a finished run. Each review is appended to the immutable event history and retains the previous score.

Custom prompts leave checks and automated scores unset for human review. Built-in prompts can receive a provisional quality and coverage score when efficiency data is incomplete. A review sets `reviewedScore` and preserves the original evaluation.

## Errors

Errors use a JSON object such as `{ "error": "Not found." }`. The API rejects unsupported fields, malformed UTF-8 JSON, oversized bodies, cross-origin requests, and credentials in prompts or review text.
