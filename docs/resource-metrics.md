# Resource metrics

`startTelemetry({ onSample, env })` samples Linux process resources. It returns an object with `stop({ storageBytes })`.

```js
const telemetry = await startTelemetry({ onSample: sample => samples.push(sample) });
const metricsSummary = await telemetry.stop({ storageBytes });
```

Each sample has `at`, `elapsedMs`, and metric objects with `value`, `unit`, and `provenance`. Unknown values are `null`. The sampler reports cgroup v2 CPU time, current and peak memory, cgroup I/O bytes, PSI `some` stall totals, aggregate network RX and TX bytes, and configured filesystem footprint.

The summary has `durationMs`, `samples`, `warnings`, `storageBytes`, and `storageCostUsd`. `storageCostUsd` is null unless `SPECMARK_STORAGE_USD_GIB_HOUR` and a non-negative storage size are available. The calculation uses binary GiB and elapsed hours.

`SPECMARK_SAMPLE_MS` enables interval samples. The start sample is always captured. A stop sample is captured when stopping. Set `SPECMARK_CGROUP_ROOT` for a test cgroup tree. Set `SPECMARK_STORAGE_PATH` to measure a path. No shell commands run. Missing files, unsupported counters, unreadable paths, and callback failures produce null values or warnings.

Cgroup, PSI, network, and storage values describe the process environment. They can include shared host, pod, or runner activity. SpecMark does not attribute these values to a provider or model.

Run verification with `node --check server/telemetry.js` and `node --test test/telemetry.test.js`.
