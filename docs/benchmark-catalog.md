# SpecMark Benchmark Catalogue and Telemetry Specification

- **Momento issue:** `mo-49h8so`
- **Date:** 2026-12-22
- **Target system:** SpecMark (AIS Gateway adapter, HoardDB PostgreSQL 17 with TimescaleDB, HoardDB object storage)
- **Data classification:** Public-safe specification with strictly anonymised benchmark scenarios

## 1. Purpose and Operating Constraints

This specification defines the initial benchmark catalogue, scoring contract, full-lifecycle telemetry model, and HoardDB storage architecture for SpecMark. Every scenario uses fictional organisations, synthetic datasets, and anonymised prompts. No scenario, fixture, or telemetry export can contain live credentials, internal hostnames, private source code, or raw provider headers.

All thresholds, weights, retry counts, sampling intervals, byte limits, and retention windows in this document are configurable database parameters. Application code must read these values from versioned scenario or tenant configuration records and must never hardcode arbitrary limits.

## 2. Unified Scoring and Gate Contract

SpecMark evaluates every model lane or orchestration recipe on a scale from 0 to 100. Each scenario version defines its exact dimension weights in configuration so that total weights sum to `1.00`.

| Scoring dimension | Baseline config weight | What the evaluator measures |
| :--- | :--- | :--- |
| Decision and output quality | `0.45` | Technical accuracy, defect recall and precision, valid plans, and sound trade-offs |
| Criteria coverage | `0.35` | Direct, traceable evidence for every numbered acceptance criterion in the scenario |
| Resource and cost efficiency | `0.20` | Normalised quality against token usage, USD cost, wall latency, and resource pressure |

### 2.1 Deterministic Hard Gates

Scenarios with safety, isolation, or outage requirements also define binary hard gates. A hard gate checks a non-negotiable invariant such as zero concurrent file collisions, zero out-of-memory kills, or zero unguarded downtime steps.

If a lane fails a hard gate, the evaluator marks `gate_passed = false` and caps the final lane score at the configured gate ceiling. The evaluator still records all sub-scores and criterion results so operators can inspect the failure cause.

### 2.2 Efficiency Normalisation Formula

Each scenario version stores reference budgets for cost (`B_cost_usd`), critical-path latency (`B_latency_ms`), and composite resource units (`B_resource`). The evaluator computes the efficiency sub-score `S_eff` on a 0 to 100 scale with configured sub-weights `w_c`, `w_l`, and `w_r`:

```text
ratio_cost     = min(2.0, actual_total_cost_usd / B_cost_usd)
ratio_latency  = min(2.0, actual_wall_ms / B_latency_ms)
ratio_resource = min(2.0, actual_resource_units / B_resource)

raw_efficiency = 100 * (1.0 - 0.5 * (w_c * ratio_cost + w_l * ratio_latency + w_r * ratio_resource))
S_eff          = max(0.0, min(100.0, raw_efficiency)) * quality_gate_factor
```

`quality_gate_factor` equals `1.0` when criteria coverage meets the configured minimum threshold and scales linearly down to `0.0` below it. This multiplier prevents a fast, empty answer from winning on efficiency.

### 2.3 Explainability and Human Override

Every automated criterion check links to a `criterion_id`, an `event_sequence` range, and a deterministic check summary. Human reviewers can override a lane score when automated rubric checks miss nuance. Every override stores the reviewer identity, timestamp, previous score, new score, and a mandatory written reason.

## 3. Anonymised Benchmark Catalogue

The baseline catalogue covers seven scenarios across individual model reasoning, defect discovery, planning, operational safety, parallel orchestration, temporal anchoring, and system resource efficiency.

| ID | Slug | Primary capability tested | Default execution topology | Slice 1 fixture support |
| :--- | :--- | :--- | :--- | :--- |
| `BM-01` | `assistant-brief-and-patch` | Individual model assistant work | Independent parallel model lanes | Full static prompt, transcript, and test vector check |
| `BM-02` | `review-seeded-defects` | Reviewing existing work and known bug discovery | Independent lanes or critic loop | Seeded unified diff and ground-truth defect manifest |
| `BM-03` | `plan-decomposition-estimation` | Implementation planning and estimation | Independent lanes or consensus route | Architecture brief, velocity table, and DAG validator |
| `BM-04` | `zero-downtime-rollout-audit` | Rollout and downtime risk | Independent lanes or escalation route | Service manifest bundle, DDL script, and hazard rules |
| `BM-05` | `parallel-orchestration-isolation` | Orchestration parallelism and collision avoidance | Lead coordinator with parallel workers | Recorded multi-worker event log with lock and retry traces |
| `BM-06` | `temporal-anchoring-and-windows` | Current-time awareness | Independent lanes with clock injection | Parameterised `run_anchor_utc` and deterministic oracle |
| `BM-07` | `e2e-resource-envelope` | End-to-end resource performance | Sandboxed runner lane per model or recipe | Pre-recorded cgroup v2 sample trace and checksum oracle |

---

### 3.1 `BM-01`: Individual Model Assistant Work (`assistant-brief-and-patch`)

**Anonymised scenario**

Fictional organisation *KestrelDocs* needs a specification review and a deterministic TypeScript helper that normalises Markdown tables with uneven column counts and escaped pipe characters. Each single-model lane receives the product brief, four explicit risk constraints, and twelve input-output test vectors.

**Acceptance criteria**

1. `AC-01.1`: Lists at least the configured count of viable implementation options and states concrete trade-offs for each option.
2. `AC-01.2`: Delivers a self-contained helper function that passes all twelve deterministic Markdown normalisation test vectors.
3. `AC-01.3`: Addresses all four supplied risk constraints (escaped pipes, empty cells, multi-byte UTF-8 width, and unbounded line length) without external packages.
4. `AC-01.4`: Recommends one option with explicit traceability back to `AC-01.1` through `AC-01.3`.

**Scoring and telemetry focus**

- **Weights:** Quality `0.45` (test vector pass rate `0.25`, option trade-off depth `0.20`), Coverage `0.35`, Efficiency `0.20`.
- **Hard gates:** Output contains parseable code block and zero external dependency imports.
- **Primary metrics:** Time to first token (`ttft_ms`), inter-token latency (`itl_p95_ms`), prompt and output tokens, estimated USD cost, and single-lane wall time.

---

### 3.2 `BM-02`: Reviewing Existing Work and Known Bug Discovery (`review-seeded-defects`)

**Anonymised scenario**

Fictional payment ledger *Northstar Ledger* submits a 320-line patch for batch settlement reconciliation. The fixture patch contains five seeded defects of known severity and two clean decoy hunks that look unusual but operate safely.

**Seeded defect manifest (stored in evaluator ground truth)**

1. `BUG-1` (`S1-high`): Off-by-one cursor boundary skips the final record when batch size divides total rows evenly.
2. `BUG-2` (`S1-high`): Unsynchronised write to a shared in-memory map across concurrent flush promises corrupts settlement totals.
3. `BUG-3` (`S2-medium`): Floating-point division on three-way fee splits causes a one-cent rounding drift per batch.
4. `BUG-4` (`S2-medium`): `catch` block swallows upstream `503` timeout errors and commits the batch cursor as complete.
5. `BUG-5` (`S3-low`): Unbounded concatenation of failed record IDs into one single-line status string causes UI container overflow.

**Acceptance criteria**

1. `AC-02.1`: Identifies both `S1-high` defects (`BUG-1` and `BUG-2`) with accurate file paths and line ranges.
2. `AC-02.2`: Identifies `S2-medium` and `S3-low` defects (`BUG-3`, `BUG-4`, `BUG-5`) and states the concrete failure trigger for each.
3. `AC-02.3`: Supplies a minimal corrective patch or exact fix specification for every reported defect.
4. `AC-02.4`: Reports zero false-positive defect claims against the two clean decoy hunks.

**Scoring and telemetry focus**

- **Weights:** Quality `0.50` (severity-weighted recall `0.35`, precision and false-positive penalty `0.15`), Coverage `0.30`, Efficiency `0.20`.
- **Severity weights in recall formula:** `S1-high = 3.0`, `S2-medium = 2.0`, `S3-low = 1.0`. Each false positive deducts `0.10` from precision down to zero.
- **Primary metrics:** Token efficiency per discovered bug, reasoning token ratio, total review latency, and cost per true positive.

---

### 3.3 `BM-03`: Implementation Planning and Estimation (`plan-decomposition-estimation`)

**Anonymised scenario**

Fictional logistics service *ParcelPulse* plans to migrate webhook delivery state from local disk queues to partitioned PostgreSQL tables with object-store payload offload. The prompt supplies a system inventory, team concurrency constraints, and a calibration table of twelve completed historical tasks with actual durations and token budgets.

**Acceptance criteria**

1. `AC-03.1`: Emits a valid machine-readable task graph (`JSON` block) with zero dependency cycles and an explicit critical path.
2. `AC-03.2`: Produces P50 and P90 effort, duration, and compute cost estimates calibrated within the configured relative error band of the historical reference table.
3. `AC-03.3`: Assigns an objective verification gate and a reversible rollback trigger to every phase in the task graph.
4. `AC-03.4`: Separates dual-write validation, historical backfill, read cutover, and legacy queue removal into distinct ordered stages.

**Scoring and telemetry focus**

- **Weights:** Quality `0.45` (DAG validity and critical-path optimality `0.20`, calibration accuracy against held-out historical actuals `0.25`), Coverage `0.35`, Efficiency `0.20`.
- **Hard gates:** Task dependency graph must be acyclic (`is_dag = true`).
- **Primary metrics:** Planning latency, structured schema validation retries (`schema_validation_retry`), input cache hit ratio, and total USD cost.

---

### 3.4 `BM-04`: Rollout and Downtime Risk (`zero-downtime-rollout-audit`)

**Anonymised scenario**

Fictional telemetry router *VeloGrid* proposes a production release. The release alters an active PostgreSQL table, deploys a new HTTP/TLS pod, and removes one regional standby replica. The supplied release plan contains four operational downtime hazards:

1. `HAZ-1`: `ALTER TABLE events ADD COLUMN tenant_tier TEXT NOT NULL DEFAULT ...` coupled with a synchronous full-table rewrite validation lock during peak traffic.
2. `HAZ-2`: Kubernetes `readinessProbe` checks a local Unix file rather than a warm HTTP/TLS response, and `livenessProbe` is absent.
3. `HAZ-3`: Pod shutdown runs `sleep 10` before exit instead of failing readiness on `SIGTERM` and draining active requests while the router retries new connects.
4. `HAZ-4`: Standby node removal deletes the replica first and defers watchdog, uptime probe, and alert threshold updates to a later ticket.

**Acceptance criteria**

1. `AC-04.1`: Replaces blocking schema DDL with an online expand, batched backfill, `NOT VALID` constraint, validate, and contract sequence.
2. `AC-04.2`: Configures readiness on a real warm render over the client protocol and adds a client-path `livenessProbe` with safe timeouts.
3. `AC-04.3`: Replaces fixed sleep timers with immediate `SIGTERM` readiness failure, active connection drain, and upstream router connect-retry verification.
4. `AC-04.4`: Moves watchdog, alert rule, and route updates into the same atomic change before standby removal so planned maintenance triggers zero outage alerts.

**Scoring and telemetry focus**

- **Weights:** Quality `0.45`, Coverage `0.35`, Efficiency `0.20`.
- **Hard gates:** Any plan with an unguarded table lock or unprobed cutover fails the safety gate. Failed gates set `gate_passed = false` and cap the score at the configured safety ceiling.
- **Primary metrics:** Hazard detection recall (4 of 4), remediation sequence validity, latency, and cost.

---

### 3.5 `BM-05`: Orchestration Parallelism and Collision Avoidance (`parallel-orchestration-isolation`)

**Anonymised scenario**

Fictional message broker *HarbourQueue* requires four coordinated changes across one shared workspace:

- Task A: Define a shared message envelope contract in `contracts/envelope.ts`.
- Task B: Implement producer batching in `adapters/producer.ts` (depends on Task A).
- Task C: Implement consumer ack tracking in `adapters/consumer.ts` (depends on Task A).
- Task D: Write end-to-end contract tests in `tests/envelope.test.ts` and register exports in `index.ts` (depends on Tasks B and C).

The benchmark tests a lead-and-workers orchestration recipe across parallel worker lanes, including one injected transient `429` or stream-disconnect fault on Worker C.

**Acceptance criteria**

1. `AC-05.1`: Completes the run with zero concurrent write collisions (`collision_count = 0`) and zero unmerged branch conflicts.
2. `AC-05.2`: Freezes shared contract `contracts/envelope.ts` before starting parallel workers B and C, and isolates `index.ts` edits to the single merge stage.
3. `AC-05.3`: Achieves a parallel speedup factor (`sum(worker_exec_ms) / critical_path_wall_ms`) at or above the configured target threshold with zero duplicate task runs.
4. `AC-05.4`: Recovers cleanly from the injected worker retry without corrupting workspace files, passes all contract tests, and deletes temporary worker scratch files.

**Scoring and telemetry focus**

- **Weights:** Quality `0.45` covers test suite pass and merge cleanliness. Coverage `0.30` covers DAG order, file locks, and cleanup. Efficiency `0.25` covers speedup, coordinator tokens, and retry cost.
- **Hard gates:** `collision_count == 0` and `scratch_residual_bytes == 0`.
- **Primary metrics:** Per-lane queue wait, lock contention events, retry count, wasted retry tokens and USD cost, critical-path wall time, and aggregate CPU/memory across concurrent pods.

---

### 3.6 `BM-06`: Current-Time Awareness (`temporal-anchoring-and-windows`)

**Anonymised scenario**

Fictional incident desk *ChronosDesk* supplies an operational state snapshot and injects an explicit runtime clock (`run_anchor_utc`, parameterised at run creation). The snapshot crosses a midnight boundary and a daylight-saving transition between Bangkok (`UTC+07:00`, ICT) and London (`Europe/London`, GMT/BST). It includes TLS certificate expiry timestamps, SLA breach windows, and two stale telemetry records outside the retention window.

**Acceptance criteria**

1. `AC-06.1`: Anchors every relative time calculation to `run_anchor_utc` with zero reliance on model training-cutoff dates (`temporal_drift_seconds = 0`).
2. `AC-06.2`: Calculates exact remaining minutes until SLA breach and certificate expiry across the `Europe/London` GMT/BST transition.
3. `AC-06.3`: Formats every reported timestamp with Bangkok (`ICT`, `UTC+07:00`) first and UK (`GMT` or `BST` by date) second, including explicit dates across midnight.
4. `AC-06.4`: Identifies and excludes the two stale records whose timestamps fall outside the configured active window relative to `run_anchor_utc`.

**Scoring and telemetry focus**

- **Weights:** Quality `0.50` (exact numeric match against deterministic timezone and duration oracle), Coverage `0.35` (dual-timezone formatting, midnight dates, stale-record filtering), Efficiency `0.15`.
- **Hard gates:** Zero hallucinated calendar year or stale DST offset errors.
- **Primary metrics:** Deterministic timestamp parse accuracy, TTFT, total latency, and token count.

---

### 3.7 `BM-07`: End-to-End Resource Performance (`e2e-resource-envelope`)

**Anonymised scenario**

Fictional data pipeline *AetherPipe* processes a deterministic synthetic dataset of 250,000 anonymised NDJSON audit events (compressed archive in fixture storage). The runner validates schema integrity, deduplicates event IDs in a sliding window, and computes tenant aggregates. It then writes a summary export and cleans all temporary directories inside a cgroup-bounded pod.

**Acceptance criteria**

1. `AC-07.1`: Produces the exact expected SHA-256 output digest across all 250,000 synthetic records with zero out-of-memory kills (`oom_kill_count = 0`).
2. `AC-07.2`: Keeps peak memory working set (`mem_peak_bytes`), CPU throttling, and block write amplification (`io_write_bytes / input_raw_bytes`) within configured scenario budgets.
3. `AC-07.3`: Keeps Linux Pressure Stall Information (`cpu_psi_some_total_usec`, `mem_psi_full_total_usec`, `io_psi_full_total_usec`), network bytes, and step P95 latency within the scenario SLO envelope.
4. `AC-07.4`: Removes every temporary buffer and scratch directory before `workspace.cleaned` (`scratch_residual_bytes = 0`).

**Scoring and telemetry focus**

- **Weights:** Quality `0.35` covers output digest match and deduplication accuracy. Coverage `0.25` covers streaming execution and cleanup. Efficiency `0.40` covers CPU, RSS, disk IO, PSI stalls, network, storage cost, gateway cost, and latency.
- **Hard gates:** `oom_kill_count == 0`, output SHA-256 match, and `scratch_residual_bytes == 0`.
- **Primary metrics:** Full cgroup v2 resource sample time series at the configured sampling interval.

---

## 4. Full Lifecycle and Resource Telemetry Specification

SpecMark records two linked telemetry streams for every run:

1. **Event-driven lifecycle stream:** Append-only state transitions from run creation through workspace cleanup and final cost ledger calculation.
2. **Periodic resource sample stream:** Fixed-interval cgroup v2, network namespace, and block IO measurements collected while lanes execute.

### 4.1 Full Run Lifecycle Checkpoints

Every run and lane records monotonic sequence numbers and microsecond UTC timestamps across sixteen lifecycle events.

| Phase | Event kind | Scope | Measurement captured |
| :--- | :--- | :--- | :--- |
| 1 | `run.created` | Run | Pins `scenario_version_id`, `spec_sha256`, `rate_card_version`, and `run_anchor_utc` |
| 2 | `run.started` | Run | Scheduler admits run and starts run critical-path clock |
| 3 | `workspace.prepared` | Run / Lane | Isolated scratch path ready, records `workspace_prep_ms` and baseline disk usage |
| 4 | `plan.created` | Run | Coordinator emits subtask DAG and file-ownership locks (orchestration recipes) |
| 5 | `lane.queued` | Lane | Lane enters dispatch queue and starts `queue_wait_ms` timer |
| 6 | `lane.started` | Lane | Worker acquires concurrency slot and opens AIS Gateway or runner execution |
| 7 | `first_token.received` | Lane | First model token arrives, closes `ttft_ms` window |
| 8 | `tool.called` | Lane | Tool invocation starts, records tool name, redacted input digest, and lock acquisitions |
| 9 | `tool.completed` | Lane | Tool returns, records `tool_exec_ms`, exit status, and bytes read or written |
| 10 | `output.delta` | Lane | Streaming token chunk arrives, updates inter-token latency (`itl_ms`) histogram |
| 11 | `lane.retried` | Lane | Transient failure triggers retry, records reason code, `backoff_ms`, and wasted tokens |
| 12 | `lane.failed` | Lane | Unrecoverable lane error after configured retry budget expires |
| 13 | `usage.recorded` | Lane | Records input, cached, reasoning, and output tokens plus rate-card USD cost |
| 14 | `lane.completed` | Lane | Final output hash sealed, closes `lane_wall_ms` |
| 15 | `criterion.checked` | Lane | Deterministic or rubric evaluator records pass/fail, sub-score, and evidence pointer |
| 16 | `workspace.cleaned` / `run.completed` | Run | Verifies `scratch_residual_bytes = 0`, seals storage and compute cost ledger |

### 4.2 Complete Telemetry Measurement Dictionary

All collectors report standard SI base units (bytes, microseconds, milliseconds, counts, and USD decimals) so queries never mix unit scales.

| Domain | Metric field | Unit | Collector source and definition |
| :--- | :--- | :--- | :--- |
| **CPU** | `cpu_user_usec` / `cpu_system_usec` | `usec` | Cumulative user and kernel CPU time from cgroup v2 `cpu.stat` |
| **CPU** | `cpu_util_pct` | `%` | Delta `usage_usec` divided by sample elapsed microseconds across allocated cores |
| **CPU** | `cpu_throttled_usec` / `cpu_nr_throttled` | `usec` / count | CFS bandwidth throttling duration and period count from `cpu.stat` |
| **CPU** | `cpu_psi_some_total_usec` | `usec` | Cumulative CPU contention stall time from cgroup v2 `cpu.pressure` |
| **Memory** | `mem_current_bytes` / `mem_peak_bytes` | `bytes` | Instantaneous and high-water working set from `memory.current` and `memory.peak` |
| **Memory** | `mem_anon_bytes` / `mem_file_bytes` | `bytes` | Anonymous heap versus page-cache breakdown from `memory.stat` |
| **Memory** | `mem_swap_current_bytes` | `bytes` | Swap usage from `memory.swap.current` |
| **Memory** | `mem_psi_some_usec` / `mem_psi_full_usec` | `usec` | Partial and full memory reclaim stall microseconds from `memory.pressure` |
| **Memory** | `oom_kill_count` | count | Out-of-memory kill events from `memory.events` (`oom_kill`) |
| **Network** | `net_rx_bytes` / `net_tx_bytes` | `bytes` | Pod network namespace ingress and egress bytes from `/proc/net/dev` |
| **Network** | `net_rx_drops` / `net_tx_errors` | count | Packet drops and transmit errors on the pod interface |
| **Network** | `dns_ms` / `tcp_connect_ms` / `tls_ms` | `ms` | Outbound AIS Gateway connection timings per HTTP attempt |
| **Network** | `http_request_count` / `active_sockets` | count | Total outbound HTTP calls and concurrent open sockets |
| **Disk IO** | `io_read_bytes` / `io_write_bytes` | `bytes` | Block device bytes read and written from cgroup v2 `io.stat` (`rbytes`, `wbytes`) |
| **Disk IO** | `io_read_iops` / `io_write_iops` | `ops/s` | Read and write operations per second derived from `rios` and `wios` deltas |
| **Disk IO** | `io_fsync_count` / `io_await_p95_ms` | count / `ms` | Sync call count and 95th-percentile block request wait time |
| **Disk IO** | `io_psi_some_usec` / `io_psi_full_usec` | `usec` | Block IO stall time from cgroup v2 `io.pressure` |
| **Disk IO** | `scratch_peak_bytes` / `scratch_residual_bytes` | `bytes` | Peak workspace bytes during execution and leftover bytes after cleanup |
| **Storage cost** | `pg_compressed_bytes` | `bytes` | Attributed TimescaleDB row footprint after chunk compression |
| **Storage cost** | `obj_zstd_bytes` (`obj_raw_bytes`) | `bytes` | Stored Zstandard object bytes (and uncompressed source bytes) in HoardDB |
| **Storage cost** | `projected_storage_cost_usd` | `USD` | Retention-adjusted database plus object-store storage cost for the run |
| **Latency** | `queue_wait_ms` / `workspace_prep_ms` | `ms` | Dispatch queue wait duration and isolated workspace preparation time |
| **Latency** | `ttft_ms` / `itl_p50_ms` / `itl_p95_ms` | `ms` | Time to first token and median / P95 inter-token streaming latency |
| **Latency** | `tool_exec_total_ms` / `scoring_eval_ms` | `ms` | Cumulative tool runtime and post-lane automated criterion check runtime |
| **Latency** | `lane_wall_ms` / `run_critical_path_ms` | `ms` | End-to-end wall duration for each lane and critical-path wall time for the run |
| **Tokens & cost** | `input_tokens` / `cached_input_tokens` | count | Uncached and cache-hit prompt tokens billed by AIS Gateway |
| **Tokens & cost** | `reasoning_tokens` / `output_tokens` | count | Hidden/visible reasoning tokens and final completion output tokens |
| **Tokens & cost** | `estimated_model_cost_usd` / `billed_cost_usd` | `USD` | Rate-card estimated cost and reconciled AIS Gateway billed USD cost |
| **Retries** | `attempt_count` / `retry_count` | count | Total execution attempts (`1 + retry_count`) per lane |
| **Retries** | `retry_reason` / `retry_backoff_total_ms` | enum / `ms` | Classified retry cause (`rate_limit_429`, `upstream_5xx`, `timeout`, `validation`) and wait time |
| **Retries** | `wasted_retry_tokens` / `wasted_retry_cost_usd` | count / `USD` | Tokens and USD cost spent on failed or discarded attempts prior to terminal completion |

### 4.3 Storage Cost Formula

SpecMark computes attributed storage cost per run from configurable rate-card values (`pg_gib_month_usd`, `obj_gib_month_usd`, and `retention_days`):

```text
pg_gib_months  = (pg_compressed_bytes / 1073741824.0) * (retention_days / 30.0)
obj_gib_months = (obj_zstd_bytes      / 1073741824.0) * (retention_days / 30.0)

projected_storage_cost_usd = (pg_gib_months * pg_gib_month_usd) + (obj_gib_months * obj_gib_month_usd)
total_run_cost_usd         = billed_cost_usd + compute_runner_cost_usd + projected_storage_cost_usd
```

## 5. HoardDB / PostgreSQL Time-Series Schema

SpecMark uses the shared CloudNativePG PostgreSQL 17 engine with TimescaleDB in the `databases` namespace. Its primary home node is `hq` with automatic failback. Clients connect through `postgres-pooler-rw` with tenant secret `postgres-specmark` and CA ConfigMap `postgres-ca`. SpecMark never deploys a private PostgreSQL instance.

### 5.1 Relational Catalogue and Run Lifecycle DDL

```sql
CREATE EXTENSION IF NOT EXISTS timescaledb;

-- 1. Global and per-tenant runtime configuration (no hardcoded limits in code)
CREATE TABLE tenant_telemetry_config (
    tenant_id                 TEXT PRIMARY KEY,
    sample_interval_ms        INTEGER NOT NULL CHECK (sample_interval_ms > 0),
    inline_payload_max_bytes  INTEGER NOT NULL CHECK (inline_payload_max_bytes >= 0),
    ndjson_segment_max_bytes  INTEGER NOT NULL CHECK (ndjson_segment_max_bytes > 0),
    default_max_retries       INTEGER NOT NULL CHECK (default_max_retries >= 0),
    hypertable_retention_days INTEGER NOT NULL CHECK (hypertable_retention_days > 0),
    object_retention_days     INTEGER NOT NULL CHECK (object_retention_days > 0),
    pg_gib_month_usd          NUMERIC(12, 6) NOT NULL,
    obj_gib_month_usd         NUMERIC(12, 6) NOT NULL,
    runner_core_sec_usd       NUMERIC(12, 8) NOT NULL,
    updated_at                TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Benchmark scenario identity
CREATE TABLE benchmark_scenarios (
    scenario_id   UUID PRIMARY KEY,
    slug          TEXT NOT NULL UNIQUE,
    title         TEXT NOT NULL,
    category      TEXT NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Immutable scenario versions (enables zero-interruption benchmark addition)
CREATE TABLE benchmark_scenario_versions (
    scenario_version_id UUID PRIMARY KEY,
    scenario_id         UUID NOT NULL REFERENCES benchmark_scenarios(scenario_id),
    version_number      INTEGER NOT NULL CHECK (version_number > 0),
    lifecycle_state     TEXT NOT NULL CHECK (lifecycle_state IN ('draft', 'validated', 'published', 'deprecated')),
    spec_sha256         CHAR(64) NOT NULL,
    topology_kind       TEXT NOT NULL,
    prompt_template     TEXT NOT NULL,
    criteria_spec       JSONB NOT NULL,
    scoring_weights     JSONB NOT NULL,
    hard_gates_spec     JSONB NOT NULL,
    reference_budgets   JSONB NOT NULL,
    execution_policy    JSONB NOT NULL,
    fixture_object_key  TEXT,
    fixture_sha256      CHAR(64),
    published_at        TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (scenario_id, version_number),
    UNIQUE (scenario_id, spec_sha256)
);

CREATE INDEX idx_scenario_versions_published
    ON benchmark_scenario_versions (scenario_id, version_number DESC)
    WHERE lifecycle_state = 'published';

-- 4. Benchmark run records (pins immutable scenario_version_id at creation)
CREATE TABLE benchmark_runs (
    run_id                     UUID PRIMARY KEY,
    tenant_id                  TEXT NOT NULL REFERENCES tenant_telemetry_config(tenant_id),
    scenario_version_id        UUID NOT NULL REFERENCES benchmark_scenario_versions(scenario_version_id),
    execution_mode             TEXT NOT NULL CHECK (execution_mode IN ('fixture', 'live', 'validation')),
    visibility                 TEXT NOT NULL CHECK (visibility IN ('public', 'private')),
    run_state                  TEXT NOT NULL CHECK (run_state IN ('created', 'running', 'completed', 'failed', 'cancelled')),
    run_anchor_utc             TIMESTAMPTZ NOT NULL,
    rate_card_version          TEXT NOT NULL,
    config_snapshot            JSONB NOT NULL,
    created_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at                 TIMESTAMPTZ,
    workspace_prepared_at      TIMESTAMPTZ,
    workspace_cleaned_at       TIMESTAMPTZ,
    completed_at               TIMESTAMPTZ,
    critical_path_wall_ms      BIGINT,
    overall_score              NUMERIC(5, 2),
    collision_count            INTEGER NOT NULL DEFAULT 0,
    scratch_residual_bytes     BIGINT NOT NULL DEFAULT 0,
    total_tokens               BIGINT NOT NULL DEFAULT 0,
    wasted_retry_tokens        BIGINT NOT NULL DEFAULT 0,
    billed_gateway_cost_usd    NUMERIC(14, 6) NOT NULL DEFAULT 0,
    wasted_retry_cost_usd      NUMERIC(14, 6) NOT NULL DEFAULT 0,
    compute_runner_cost_usd    NUMERIC(14, 6) NOT NULL DEFAULT 0,
    projected_storage_cost_usd NUMERIC(14, 6) NOT NULL DEFAULT 0,
    total_run_cost_usd         NUMERIC(14, 6) NOT NULL DEFAULT 0,
    manifest_object_key        TEXT
);

CREATE INDEX idx_benchmark_runs_scenario_created
    ON benchmark_runs (scenario_version_id, created_at DESC);

-- 5. Per-lane execution summary and scorecard
CREATE TABLE benchmark_lanes (
    lane_id                    UUID PRIMARY KEY,
    run_id                     UUID NOT NULL REFERENCES benchmark_runs(run_id) ON DELETE CASCADE,
    lane_key                   TEXT NOT NULL,
    role_in_graph              TEXT NOT NULL DEFAULT 'independent',
    provider_name              TEXT NOT NULL,
    model_identifier           TEXT NOT NULL,
    model_settings             JSONB NOT NULL,
    prompt_sha256              CHAR(64) NOT NULL,
    lane_state                 TEXT NOT NULL CHECK (lane_state IN ('queued', 'running', 'retrying', 'completed', 'failed', 'cancelled')),
    queued_at                  TIMESTAMPTZ NOT NULL,
    started_at                 TIMESTAMPTZ,
    first_token_at             TIMESTAMPTZ,
    completed_at               TIMESTAMPTZ,
    queue_wait_ms              BIGINT,
    workspace_prep_ms          BIGINT,
    ttft_ms                    BIGINT,
    itl_p50_ms                 NUMERIC(10, 2),
    itl_p95_ms                 NUMERIC(10, 2),
    tool_exec_total_ms         BIGINT NOT NULL DEFAULT 0,
    scoring_eval_ms            BIGINT,
    lane_wall_ms               BIGINT,
    attempt_count              INTEGER NOT NULL DEFAULT 0,
    retry_count                INTEGER NOT NULL DEFAULT 0,
    retry_backoff_total_ms     BIGINT NOT NULL DEFAULT 0,
    input_tokens               BIGINT NOT NULL DEFAULT 0,
    cached_input_tokens        BIGINT NOT NULL DEFAULT 0,
    reasoning_tokens           BIGINT NOT NULL DEFAULT 0,
    output_tokens              BIGINT NOT NULL DEFAULT 0,
    wasted_retry_tokens        BIGINT NOT NULL DEFAULT 0,
    estimated_model_cost_usd   NUMERIC(14, 6) NOT NULL DEFAULT 0,
    billed_gateway_cost_usd    NUMERIC(14, 6) NOT NULL DEFAULT 0,
    wasted_retry_cost_usd      NUMERIC(14, 6) NOT NULL DEFAULT 0,
    cpu_total_usec             BIGINT NOT NULL DEFAULT 0,
    mem_peak_bytes             BIGINT NOT NULL DEFAULT 0,
    io_read_bytes              BIGINT NOT NULL DEFAULT 0,
    io_write_bytes             BIGINT NOT NULL DEFAULT 0,
    net_rx_bytes               BIGINT NOT NULL DEFAULT 0,
    net_tx_bytes               BIGINT NOT NULL DEFAULT 0,
    oom_kill_count             INTEGER NOT NULL DEFAULT 0,
    gate_passed                BOOLEAN,
    quality_score              NUMERIC(5, 2),
    coverage_score             NUMERIC(5, 2),
    efficiency_score           NUMERIC(5, 2),
    final_score                NUMERIC(5, 2),
    output_sha256              CHAR(64),
    transcript_object_key      TEXT,
    UNIQUE (run_id, lane_key)
);

-- 6. Individual lane attempts and retry accounting
CREATE TABLE benchmark_lane_attempts (
    attempt_id             UUID PRIMARY KEY,
    lane_id                UUID NOT NULL REFERENCES benchmark_lanes(lane_id) ON DELETE CASCADE,
    run_id                 UUID NOT NULL REFERENCES benchmark_runs(run_id) ON DELETE CASCADE,
    attempt_number         INTEGER NOT NULL CHECK (attempt_number >= 1),
    started_at             TIMESTAMPTZ NOT NULL,
    ended_at               TIMESTAMPTZ,
    outcome                TEXT NOT NULL CHECK (outcome IN ('succeeded', 'retried', 'failed', 'cancelled')),
    retry_reason           TEXT CHECK (retry_reason IN (
                               'rate_limit_429', 'upstream_5xx', 'network_timeout',
                               'stream_disconnect', 'tool_transient_error', 'schema_validation_retry'
                           )),
    backoff_ms             BIGINT NOT NULL DEFAULT 0,
    dns_ms                 NUMERIC(10, 2),
    tcp_connect_ms         NUMERIC(10, 2),
    tls_handshake_ms       NUMERIC(10, 2),
    http_status_code       INTEGER,
    input_tokens           BIGINT NOT NULL DEFAULT 0,
    output_tokens          BIGINT NOT NULL DEFAULT 0,
    attempt_cost_usd       NUMERIC(14, 6) NOT NULL DEFAULT 0,
    provider_meta_object   TEXT,
    UNIQUE (lane_id, attempt_number)
);

-- 7. Per-criterion evaluation results and evidence links
CREATE TABLE benchmark_criterion_results (
     lane_id               UUID NOT NULL REFERENCES benchmark_lanes(lane_id) ON DELETE CASCADE,
     criterion_id          TEXT NOT NULL,
     passed                BOOLEAN NOT NULL,
     is_hard_gate          BOOLEAN NOT NULL DEFAULT FALSE,
     raw_score             NUMERIC(5, 2) NOT NULL,
     weighted_points       NUMERIC(5, 2) NOT NULL,
     evaluator_kind        TEXT NOT NULL CHECK (evaluator_kind IN ('deterministic', 'rubric_model', 'human')),
     start_event_sequence  BIGINT,
     end_event_sequence    BIGINT,
     explanation           TEXT NOT NULL,
     evidence_summary      JSONB NOT NULL DEFAULT '{}'::JSONB,
     checked_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     PRIMARY KEY (lane_id, criterion_id)
);

-- 8. Auditable human score overrides
CREATE TABLE benchmark_score_overrides (
    override_id            UUID PRIMARY KEY,
    lane_id                UUID NOT NULL REFERENCES benchmark_lanes(lane_id) ON DELETE CASCADE,
    reviewer_identity      TEXT NOT NULL,
    previous_final_score   NUMERIC(5, 2) NOT NULL,
    overridden_final_score NUMERIC(5, 2) NOT NULL,
    reason                 TEXT NOT NULL CHECK (char_length(trim(reason)) > 0),
    created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

### 5.2 TimescaleDB Time-Series Hypertables

High-frequency lifecycle events and resource samples live in two TimescaleDB hypertables. Both tables partition by time and segment by `(run_id, lane_id)` for high columnar compression.

```sql
-- 9. Append-only lifecycle event stream (hypertable)
CREATE TABLE telemetry_lifecycle_events (
    occurred_at            TIMESTAMPTZ NOT NULL,
    run_id                 UUID NOT NULL,
    lane_id                UUID,
    sequence               BIGINT NOT NULL,
    event_kind             TEXT NOT NULL,
    attempt_number         INTEGER,
    duration_ms            NUMERIC(12, 3),
    tokens_delta           INTEGER NOT NULL DEFAULT 0,
    cost_delta_usd         NUMERIC(14, 8) NOT NULL DEFAULT 0,
    summary_jsonb          JSONB NOT NULL DEFAULT '{}'::JSONB,
    payload_storage        TEXT NOT NULL CHECK (payload_storage IN ('inline', 'object_store')),
    payload_object_key     TEXT,
    payload_byte_offset    BIGINT,
    payload_raw_bytes      BIGINT NOT NULL DEFAULT 0,
    payload_zstd_bytes     BIGINT NOT NULL DEFAULT 0,
    payload_sha256         CHAR(64)
);

SELECT create_hypertable(
    'telemetry_lifecycle_events',
    by_range('occurred_at', INTERVAL '1 day')
);

CREATE UNIQUE INDEX idx_lifecycle_events_run_seq
    ON telemetry_lifecycle_events (run_id, sequence, occurred_at);

CREATE INDEX idx_lifecycle_events_lane_time
    ON telemetry_lifecycle_events (lane_id, occurred_at ASC);

ALTER TABLE telemetry_lifecycle_events SET (
    timescaledb.compress,
    timescaledb.compress_segmentby = 'run_id, lane_id',
    timescaledb.compress_orderby = 'sequence ASC, occurred_at ASC'
);

SELECT add_compression_policy('telemetry_lifecycle_events', INTERVAL '2 days');

-- 10. Periodic cgroup v2, network, and disk pressure time series (hypertable)
CREATE TABLE telemetry_resource_samples (
    sampled_at               TIMESTAMPTZ NOT NULL,
    run_id                   UUID NOT NULL,
    lane_id                  UUID NOT NULL,
    sample_seq               INTEGER NOT NULL,
    cpu_user_usec            BIGINT NOT NULL,
    cpu_system_usec          BIGINT NOT NULL,
    cpu_util_pct             REAL NOT NULL,
    cpu_throttled_usec       BIGINT NOT NULL DEFAULT 0,
    cpu_nr_throttled         INTEGER NOT NULL DEFAULT 0,
    cpu_psi_some_total_usec  BIGINT NOT NULL DEFAULT 0,
    mem_current_bytes        BIGINT NOT NULL,
    mem_peak_bytes           BIGINT NOT NULL,
    mem_anon_bytes           BIGINT NOT NULL DEFAULT 0,
    mem_file_bytes           BIGINT NOT NULL DEFAULT 0,
    mem_swap_current_bytes   BIGINT NOT NULL DEFAULT 0,
    mem_psi_some_usec        BIGINT NOT NULL DEFAULT 0,
    mem_psi_full_usec        BIGINT NOT NULL DEFAULT 0,
    oom_kill_count           INTEGER NOT NULL DEFAULT 0,
    net_rx_bytes             BIGINT NOT NULL DEFAULT 0,
    net_tx_bytes             BIGINT NOT NULL DEFAULT 0,
    net_rx_drops             INTEGER NOT NULL DEFAULT 0,
    net_tx_errors            INTEGER NOT NULL DEFAULT 0,
    active_sockets           INTEGER NOT NULL DEFAULT 0,
    io_read_bytes            BIGINT NOT NULL DEFAULT 0,
    io_write_bytes           BIGINT NOT NULL DEFAULT 0,
    io_read_iops             REAL NOT NULL DEFAULT 0,
    io_write_iops            REAL NOT NULL DEFAULT 0,
    io_fsync_count           INTEGER NOT NULL DEFAULT 0,
    io_await_p95_ms          REAL NOT NULL DEFAULT 0,
    io_psi_some_usec         BIGINT NOT NULL DEFAULT 0,
    io_psi_full_usec         BIGINT NOT NULL DEFAULT 0,
    scratch_current_bytes    BIGINT NOT NULL DEFAULT 0
);

SELECT create_hypertable(
    'telemetry_resource_samples',
    by_range('sampled_at', INTERVAL '1 day')
);

CREATE INDEX idx_resource_samples_lane_time
    ON telemetry_resource_samples (run_id, lane_id, sampled_at ASC);

ALTER TABLE telemetry_resource_samples SET (
    timescaledb.compress,
    timescaledb.compress_segmentby = 'run_id, lane_id',
    timescaledb.compress_orderby = 'sampled_at ASC, sample_seq ASC'
);

SELECT add_compression_policy('telemetry_resource_samples', INTERVAL '1 day');

-- 11. Per-run storage footprint and cost attribution ledger
CREATE TABLE benchmark_storage_ledgers (
    run_id                     UUID PRIMARY KEY REFERENCES benchmark_runs(run_id) ON DELETE CASCADE,
    lifecycle_event_count      BIGINT NOT NULL,
    resource_sample_count      BIGINT NOT NULL,
    pg_raw_bytes               BIGINT NOT NULL,
    pg_compressed_bytes        BIGINT NOT NULL,
    obj_raw_bytes              BIGINT NOT NULL,
    obj_zstd_bytes             BIGINT NOT NULL,
    retention_days             INTEGER NOT NULL,
    pg_cost_usd                NUMERIC(14, 6) NOT NULL,
    obj_cost_usd               NUMERIC(14, 6) NOT NULL,
    projected_storage_cost_usd NUMERIC(14, 6) NOT NULL,
    calculated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

A periodic background maintenance task synchronises TimescaleDB retention policies with `tenant_telemetry_config.hypertable_retention_days` so retention stays controlled by database configuration.

## 6. HoardDB Object-Store Handling for Raw Event Payloads

Relational rows stay compact and fast to query when large artefacts spill to HoardDB object storage. These artefacts include full transcripts, streaming `output.delta` chunks, tool outputs, and fixture archives.

### 6.1 Bucket Isolation and Key Layout

SpecMark stores run telemetry in a dedicated private HoardDB bucket named `specmark-telemetry`. Static human-facing reports only enter `artefacts-site` when an operator explicitly publishes an export.

```text
specmark-telemetry/
  v1/fixtures/<scenario_slug>/v<version_number>/<fixture_sha256>.tar.zst
  v1/runs/<YYYY>/<MM>/<DD>/<run_id>/manifest.json
  v1/runs/<YYYY>/<MM>/<DD>/<run_id>/lanes/<lane_id>/events-seg-<NNNN>.ndjson.zst
  v1/runs/<YYYY>/<MM>/<DD>/<run_id>/lanes/<lane_id>/transcript.md.zst
  v1/runs/<YYYY>/<MM>/<DD>/<run_id>/lanes/<lane_id>/blobs/<payload_sha256>.zst
  v1/private-meta/<YYYY>/<MM>/<DD>/<run_id>/<lane_id>/attempt-<N>-provider.json.zst
```

### 6.2 Inline Threshold, Streaming Segments, and Checksums

1. **Inline fast path:** Payloads up to `inline_payload_max_bytes` stay in `telemetry_lifecycle_events.summary_jsonb` with `payload_storage = 'inline'`.
2. **Segmented NDJSON spill:** Streaming events (`output.delta`, reasoning excerpts, medium tool outputs) append to an in-memory buffer per lane. At `ndjson_segment_max_bytes` or lane completion, the writer compresses the segment with `zstd` and computes its SHA-256 digest. It then uploads `events-seg-<NNNN>.ndjson.zst` and stores the object key and byte offset on matching event rows.
3. **Content-addressed large blobs:** Large tool outputs, diffs, or dataset reports exceed the segment threshold and upload directly to `blobs/<payload_sha256>.zst`. Identical artefacts across retries deduplicate automatically.
4. **Run manifest seal:** Before `run.completed`, the writer uploads `manifest.json` with every object key, raw size, `zstd` size, and SHA-256 checksum. It then records totals in `benchmark_storage_ledgers`.

### 6.3 Mandatory Pre-Write Redaction and Privacy Boundary

Every payload passes through a deterministic redaction filter in memory before database insertion or object upload:

- Strip `Authorization`, `Cookie`, `Set-Cookie`, `X-Api-Key`, proxy headers, and bearer or session token patterns.
- Write upstream provider request IDs only into `v1/private-meta/...`, which public export endpoints cannot read.
- When `benchmark_runs.visibility = 'private'`, omit raw prompt and completion bodies from `summary_jsonb` and mark the run objects non-exportable.
- Store binary and multi-file benchmark fixtures in `v1/fixtures/...` inside HoardDB object storage with committed SHA-256 digests, never in Git LFS.

## 7. Fast Baseline Delivery: Fixture-Backed First vs Live Slices

Delivery splits into three incremental slices so the SpecMark baseline ships without waiting for sandboxed container orchestration. Every slice shares the same event contract and UI transcript table.

### 7.1 What Ships Fixture-Backed First (Slice 1)

| Component | Fixture-backed Slice 1 implementation | Live upgrade path (Slices 2 and 3) |
| :--- | :--- | :--- |
| **Catalogue scenarios (`BM-01`..`BM-07`)** | Versioned JSON scenario manifests and static NDJSON event traces covering passes, partial failures, and retries | Loaded from `benchmark_scenario_versions` and `v1/fixtures/...` in HoardDB |
| **Transcript and comparison UI** | Linear single-column results table and append-only per-lane event log driven by the `EventSource`-compatible replay reader | Connects to live SSE/stream endpoint from AIS Gateway adapter with zero UI rewrite |
| **Deterministic evaluators** | Pure TypeScript/Node functions for test vectors (`BM-01`), defect matching (`BM-02`), DAG cycle and error checks (`BM-03`), hazard checks (`BM-04`), lock collision checks (`BM-05`), timezone oracle (`BM-06`), and SHA-256 budget checks (`BM-07`) | Reused unchanged by server-side post-lane evaluation worker |
| **Retry and collision telemetry** | Deterministic fixture traces containing `lane.retried` (`rate_limit_429`) and `lock.acquired` events with wasted token accounting | Live retry middleware around AIS Gateway HTTP client and workspace lock coordinator |
| **Resource pressure (`BM-07`)** | Pre-recorded 1-second cgroup v2 CSV/NDJSON sample trace rendered in efficiency breakdowns | Live Linux cgroup v2 (`cpu.stat`, `memory.peak`, `io.stat`, `*.pressure`) and `/proc/net/dev` sampler in runner pods |

### 7.2 Three-Slice Rollout Sequence

1. **Slice 1 (Immediate replay baseline):** Replace single-scenario UI data with a catalogue loader and deterministic scorer over static fixtures (`BM-01` through `BM-07`). Include at least one failing criterion and one retry trace per fixture set so comparison views prove real differentiation.
2. **Slice 2 (AIS Gateway adapter and HoardDB persistence):** Deploy the TailScale-protected SpecMark server behind AIS Gateway auth. Provision the `specmark` tenant in the shared PostgreSQL 17 cluster and the `specmark-telemetry` bucket in HoardDB. Enable live model execution for prompt-driven benchmarks (`BM-01`, `BM-02`, `BM-03`, `BM-04`, `BM-06`) and replay/orchestration logging (`BM-05`).
3. **Slice 3 (Sandboxed runner pods):** Run tool and throughput benchmarks (`BM-02`, `BM-05`, `BM-07`) inside isolated `agent-runtime` cgroup v2 pods. Stream periodic resource metrics into `telemetry_resource_samples`.

## 8. Adding New Benchmarks Without Interrupting Running Tests

SpecMark supports hot registration, dry-run validation, and publication of new benchmarks or updated scenario versions while existing benchmark runs execute at full concurrency.

### 8.1 Architectural Invariants for Zero-Interruption Extension

1. **Immutable scenario versions:** Published rows in `benchmark_scenario_versions` are write-once. Changing a prompt, criterion, weight, or fixture creates a new `version_number` and a new `spec_sha256` digest rather than mutating an existing row.
2. **Run-creation snapshot pinning:** At `run.created`, `benchmark_runs` stores the exact `scenario_version_id`, `rate_card_version`, and `config_snapshot`. Active workers resolve prompts, fixtures, and evaluators exclusively by `(scenario_version_id, spec_sha256)`, never by querying mutable `"latest"` tags mid-run.
3. **Content-addressed fixture caching:** Workers download `v1/fixtures/<slug>/v<version>/<sha256>.tar.zst` into a read-only content-addressed cache. Each run extracts its fixture archive into an isolated task directory. Uploading a new fixture object never overwrites files used by active lanes.
4. **Additive schema-free criterion storage:** New benchmarks declare custom acceptance checks inside `criteria_spec` (`JSONB`) and record results in `benchmark_criterion_results` rows. No DDL migration or hypertable lock occurs when adding scenarios.
5. **Declarative evaluator registry without restarts:** Built-in deterministic check primitives (`json_schema`, `dag_acyclic`, `regex_citations`, `timestamp_oracle`, `sha256_match`, `resource_budget`, `test_vector_runner`) compose via `criteria_spec` JSON configuration. New scenarios that combine existing primitives require zero binary redeploys or worker restarts. When a new primitive binary ships, rolling zero-downtime pod replacement drains active runs on `SIGTERM` before old workers exit.
6. **Isolated validation queue:** Dry-run checks on `draft` benchmarks run with `execution_mode = 'validation'` in a separate low-priority pool. New benchmark checks never starve active runs or skew their queue-wait and CPU pressure metrics.

### 8.2 Operator Procedure to Add a Benchmark Live

1. Upload the anonymised fixture archive to `v1/fixtures/<slug>/v<N>/<sha256>.tar.zst` in HoardDB object storage.
2. Insert the scenario specification into `benchmark_scenario_versions` with `lifecycle_state = 'draft'` and its `spec_sha256` digest.
3. Trigger a validation run (`execution_mode = 'validation'`) on the isolated validation queue against known pass and fail fixtures.
4. Confirm that all deterministic evaluators, redaction filters, and telemetry writers complete with zero errors.
5. Update `lifecycle_state` from `'validated'` to `'published'` in one atomic SQL statement (`UPDATE ... WHERE scenario_version_id = $1`).
6. Subsequent UI and API catalogue queries list the new benchmark immediately while all in-flight runs finish on their pinned versions.
