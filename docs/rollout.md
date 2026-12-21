# Update a release with active runs

Give each release its own worker and Service. Keep the old worker running until its admitted work settles.

1. Stage the new release with an open admission policy. Verify its image, readiness, private metrics and database access.
2. Route traffic to the new Service. Verify its release ID through the edge before closing the old release.
3. Project a closed policy for the old release. Keep its listener, database access, private scrape and model gateway bindings available.
4. Retire the old release after each original worker reports a fresh positive sample for the closed revision.

## Admission policy

Set `SPECMARK_RELEASE_ID` to the worker's release ID. Set `SPECMARK_ADMISSION_FILE` to a read-only projected JSON file. Mount the directory so that atomic updates become visible without a process restart.

```json
{"releaseId":"release-20261222","revision":"policy-2","admission":"closed"}
```

Release IDs and revisions start with an ASCII letter or digit. Subsequent characters can also include dots, underscores and hyphens. Use a new revision for each policy change.

Each admission reads the file and requires an exact release ID match, a valid revision and an explicit `open` or `closed` state. A closed, missing or invalid policy returns HTTP 503 for new runs. When both environment variables are absent, standalone workers admit work as usual.

`GET /api/config` includes the safe configured `releaseId`. `GET /readyz` continues to report service health when admission closes. Check the policy metric to verify the worker's observed admission revision.

## Runs and retirement

Admission closure preserves admitted runs and their automatic archives. Manual questions can wait indefinitely. The replacement worker reads the shared journal and submits answers or cancellations for the original worker to apply. Send new archive retries to the open worker.

On the private metrics listener, `specmark_release_retirement_ready{release_id,revision,process_id}` reports the policy revision each process observed. A valid open policy reports `0`. A closed policy reports `1` after every admitted create, job and archive write has finished and settlement is confirmed. The series is absent when policy is missing, invalid or disabled.

A confirmed archive failure is a durable outcome that permits retirement. An unconfirmed admission, terminal state or archive outcome holds retirement. Inspect the shared journal before manually retiring a worker in this state.

If a worker loses the reply to a final write, it reads the snapshot and journal together. It accepts one matching outcome and finish time. It records a failure only if the run is still open under the database lock. Missing or inconsistent evidence stops automatic archival. The worker does not repeat inference. A lost write acknowledgement keeps that process fenced from automatic retirement, even after recovery.

Record the original pod UID and process ID when monitoring each worker. Require a fresh `1` that matches both identities, the old release ID and its current closed revision. A missing sample, failed settlement or replacement process holds retirement.

For rollback, reopen the preceding release with a new revision. Confirm that its process observed the update before changing the route back.

Emergency SIGTERM uses the existing shutdown path. That path stops intake and cancels pending questions so the process can exit.
