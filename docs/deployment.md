# Private deployment

SpecMark has no application login. Restrict the entire service to authorised members of a private network. This includes the API, run history, static assets and monitoring endpoints. Each authorised operator can see shared benchmark data and initiate billable model requests.

## Package the service

Build from a clean checkout of the reviewed commit in the delivery pipeline. Use the repository root as the context and select `Containerfile` explicitly. The following BuildKit command writes an OCI archive to a CI artefact directory outside the checkout.

```sh
buildctl --addr "$CI_BUILDKIT_ADDR" build \
  --frontend dockerfile.v0 \
  --local context=. \
  --local dockerfile=. \
  --opt filename=Containerfile \
  --output "type=oci,dest=$ARTIFACT_DIR/specmark.oci.tar"
```

The image pins the Node.js base by digest. The dependency stage installs production packages from the lockfile with lifecycle scripts disabled. The runtime imports the gateway dependencies, database drivers and scenario catalogue during the build.

The build context uses an allowlist in `.dockerignore`. Update it with new runtime modules or public assets. Keep tests, credentials, development files, database files and run exports outside that list. Scan the image in CI and deploy the approved digest.

## Configure the private service

1. Create a dedicated role and isolated schema on the shared PostgreSQL service. Set the role's search path to that schema.
2. Allow connection, schema use, creation of the application's tables, and reads, inserts and updates on those tables. Keep administrative privileges disabled.
3. Inject the database URL and dedicated gateway key as runtime secrets. Configure the [origin, model catalogue and telemetry](configuration.md).
4. Run the image as UID and GID `1000` with a read-only root filesystem. Drop all capabilities and disable privilege escalation.
5. Route private HTTPS traffic to the HTTP listener on port `4173`. Preserve the browser's origin. Restrict direct access to trusted ingress and monitoring clients.
6. Permit only required outbound traffic, including DNS, the configured gateway and the shared database. Keep TLS verification enabled.

The server creates its tables at startup. Its PostgreSQL schema lock serialises concurrent initialisation. Production stores runs and events in PostgreSQL and requires no writable application volume.

## Verify and roll out

| Request | Expected behaviour |
| --- | --- |
| `GET /healthz` | HTTP 200 on the real HTTP listener. Use this for liveness. |
| `GET /readyz` | HTTP 200 after startup with gateway configuration. New requests must avoid a draining replica. |
| `GET /metrics` | Prometheus text with active runs, outcomes and process counters. Scrape each replica privately. |
| `GET /api/config` | The expected model list and configuration status. No credentials. |

Readiness does not make a billable model request. Before sending traffic, check that the workspace and its scripts load through the intended route. Verify the database with a history read. Confirm that unauthorised clients cannot reach the service.

Start with one anonymised scenario and one model. Verify the output, recorded checks, usage and timestamps. Reload the run from history. Compare the same saved input against a second model or a draft and review route.

Use a rolling update that keeps the previous replica available until its replacement is ready. Allow retries for connection failures before request delivery. Never replay an accepted run submission.

The Node process receives `SIGTERM` directly. It stops new work, waits for active requests and runs, then closes storage. Size the termination grace period for the longest supported run. Keep credentials valid until previous replicas finish.

An active run belongs to its original process. Route cancellation to that replica. A forced termination can interrupt work. Persisted events do not resume a remote generation. Test a rollout during an active run and confirm one terminal result without duplicate gateway requests.

Keep scenario versions and database changes compatible across revisions. If a replacement fails validation, restore the previous image digest with the same drain procedure. Preserve the database and run history.
