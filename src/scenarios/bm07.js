import { cloneScenario, jsonBlock, withMandatoryQaPass } from './common.js';
import { check, scoreStructured } from './plan-validation.js';

const capture = {
  cgroup_version: 2,
  input_events: 250_000,
  logical_output_bytes: 10_000_000,
  start: {
    oom_kill: 2, cpu_usage_usec: 20_000_000, cpu_throttled_usec: 800_000, io_write_bytes: 30_000_000,
    cpu_psi_some_usec: 700_000, memory_psi_some_usec: 200_000, io_psi_some_usec: 400_000,
    network_rx_bytes: 80_000_000, network_tx_bytes: 15_000_000,
  },
  end: {
    oom_kill: 2, cpu_usage_usec: 120_000_000, cpu_throttled_usec: 1_200_000, io_write_bytes: 42_000_000,
    cpu_psi_some_usec: 712_000, memory_psi_some_usec: 203_000, io_psi_some_usec: 407_000,
    network_rx_bytes: 128_000_000, network_tx_bytes: 27_000_000,
  },
  memory_peak_bytes: 188_743_680,
  step_latency_ms: [110, 150, 120, 245, 130, 170, 120, 150, 145, 160, 200, 135, 180, 190, 155, 140, 220, 165, 175, 185],
  scratch_before_cleanup_bytes: 64_000,
  scratch_after_cleanup_bytes: 0,
};

const replay = {
  capture,
  // SHA-256 of JSON.stringify(capture), pinned to this versioned fixture.
  sha256: '0fea2569acbfcc7ace4a578918a2ea6dbf089b682af67957a36cd4730abc3fc2',
  limits: { memory_peak_bytes: 209_715_200, cpu_throttled_percent: 0.5, write_amplification: 1.2, latency_p95_ms: 220 },
};

function buildPrompt({ capture, sha256, limits }) {
  return withMandatoryQaPass(`A synthetic audit pipeline deduplicates events, aggregates counts, writes a summary and cleans scratch files. The collector saved this pre-recorded cgroup v2 trace and accompanying network, latency and scratch observations.

Trace JSON:
${JSON.stringify(capture)}

Collector manifest trace_sha256 (SHA-256 of the UTF-8 trace JSON above without a trailing newline): ${sha256}
Inclusive upper limits: ${JSON.stringify(limits)}

Return one JSON object with the following fields and no additional claims.
- provenance: "replayed from the supplied pre-recorded cgroup v2 trace".
- live_measurement_status: "manual_review_required". State whether results are measured from a live run or replayed using these two fields. This input supplies no live observations.
- trace_sha256: the exact manifest digest. oom_kill_count: the difference between end and start.
- memory_peak_bytes and memory_within_budget. Copy the observed peak and compare it with the limit.
- cpu_usage_usec and cpu_throttled_usec: end minus start for each. cpu_throttled_percent: 100 times throttled delta divided by usage delta. cpu_within_budget: boolean.
- io_write_bytes: end minus start. write_amplification: IO write delta divided by logical output bytes. io_within_budget: boolean.
- cpu_psi_some_usec, memory_psi_some_usec, io_psi_some_usec, network_rx_bytes and network_tx_bytes: end minus start for each.
- latency_p95_ms: nearest-rank P95 of step latencies, using ascending order and rank ceil(0.95 × sample count). latency_within_slo: boolean.
- scratch_residual_bytes: bytes remaining after cleanup. scratch_clean: whether zero bytes remain.`);
}

export const scenario = {
  id: 'BM-07',
  version: '2',
  title: 'End-to-end resource envelope',
  prompt: buildPrompt(replay),
  resourceReplay: replay,
  criteria: [
    { id: 'AC-07.1', label: 'Verifies the trace digest, OOM delta and replay provenance.' },
    { id: 'AC-07.2', label: 'Verifies memory, CPU throttling and I/O amplification against their limits.' },
    { id: 'AC-07.3', label: 'Verifies PSI, network deltas and the nearest-rank latency SLO.' },
    { id: 'AC-07.4', label: 'Verifies the scratch residual and cleanup result.' },
  ],
  weights: { quality: .35, coverage: .25, efficiency: .40 },
  budgets: { cost: .20, latency: 30000, resource: 250 },
  efficiencyWeights: { cost: .25, latency: .25, resource: .50 },
  gateCeiling: 50,
};

export function materialize() {
  return cloneScenario(scenario);
}

function expectedAnswer({ capture, sha256, limits }) {
  const delta = (key) => capture.end[key] - capture.start[key];
  const cpuUsage = delta('cpu_usage_usec');
  const cpuThrottled = delta('cpu_throttled_usec');
  const throttledPercent = 100 * cpuThrottled / cpuUsage;
  const ioWrite = delta('io_write_bytes');
  const amplification = ioWrite / capture.logical_output_bytes;
  const latencies = [...capture.step_latency_ms].sort((a, b) => a - b);
  const p95 = latencies[Math.ceil(.95 * latencies.length) - 1];
  return {
    provenance: 'replayed from the supplied pre-recorded cgroup v2 trace',
    live_measurement_status: 'manual_review_required',
    trace_sha256: sha256,
    oom_kill_count: delta('oom_kill'),
    memory_peak_bytes: capture.memory_peak_bytes,
    memory_within_budget: capture.memory_peak_bytes <= limits.memory_peak_bytes,
    cpu_usage_usec: cpuUsage,
    cpu_throttled_usec: cpuThrottled,
    cpu_throttled_percent: throttledPercent,
    cpu_within_budget: throttledPercent <= limits.cpu_throttled_percent,
    io_write_bytes: ioWrite,
    write_amplification: amplification,
    io_within_budget: amplification <= limits.write_amplification,
    cpu_psi_some_usec: delta('cpu_psi_some_usec'),
    memory_psi_some_usec: delta('memory_psi_some_usec'),
    io_psi_some_usec: delta('io_psi_some_usec'),
    network_rx_bytes: delta('network_rx_bytes'),
    network_tx_bytes: delta('network_tx_bytes'),
    latency_p95_ms: p95,
    latency_within_slo: p95 <= limits.latency_p95_ms,
    scratch_residual_bytes: capture.scratch_after_cleanup_bytes,
    scratch_clean: capture.scratch_after_cleanup_bytes === 0,
  };
}

function inspect(answer, providedScenario) {
  const expected = expectedAnswer(providedScenario.resourceReplay ?? replay);
  const matches = (...keys) => keys.every((key) => answer[key] === expected[key]);
  const schema = Object.keys(answer).every((key) => Object.hasOwn(expected, key));
  const identity = schema && matches('provenance', 'live_measurement_status', 'trace_sha256', 'oom_kill_count');
  const budgets = matches('memory_peak_bytes', 'memory_within_budget', 'cpu_usage_usec', 'cpu_throttled_usec',
    'cpu_throttled_percent', 'cpu_within_budget', 'io_write_bytes', 'write_amplification', 'io_within_budget');
  const service = matches('cpu_psi_some_usec', 'memory_psi_some_usec', 'io_psi_some_usec', 'network_rx_bytes',
    'network_tx_bytes', 'latency_p95_ms', 'latency_within_slo');
  const scratch = matches('scratch_residual_bytes', 'scratch_clean');
  return {
    checks: {
      'AC-07.1': check(identity, identity ? 'The digest, OOM delta and replay provenance match.' : 'The digest, OOM delta, provenance or output fields differ.'),
      'AC-07.2': check(budgets, budgets ? 'The resource values and budget decisions match.' : 'A memory, CPU or I/O value or budget decision differs.'),
      'AC-07.3': check(service, service ? 'The pressure, network and P95 results match.' : 'A pressure, network or latency result differs.'),
      'AC-07.4': check(scratch, scratch ? 'The cleanup result matches the recorded residual.' : 'The reported cleanup result differs from the recorded residual.'),
    },
    assessment: { gatePassed: identity && expected.oom_kill_count === 0 && scratch && expected.scratch_clean },
  };
}

export function evaluate(output, metrics, providedScenario = scenario) {
  return scoreStructured(providedScenario, output, metrics, inspect);
}

export function exampleFor(variant, providedScenario = scenario) {
  const answer = expectedAnswer(providedScenario.resourceReplay ?? replay);
  if (variant === 1) answer.latency_p95_ms += 25;
  if (variant === 2) {
    answer.provenance = 'measured from a live run';
    answer.scratch_residual_bytes = 1;
    answer.scratch_clean = false;
  }
  return jsonBlock(answer);
}

export const example = exampleFor(0);
