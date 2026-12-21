import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { evaluateScenario, exampleOutput, materializeScenario } from '../src/scenarios.js';
import { readJson } from '../src/scenarios/common.js';

function evaluate(scenario, answer) {
  return evaluateScenario(scenario, JSON.stringify(answer));
}

function passes(scenario, answer) {
  const result = evaluate(scenario, answer);
  assert.deepEqual(result.checks.map(({ passed }) => passed), [true, true, true, true]);
  assert.equal(result.gatePassed, true);
  assert.equal(result.scoreBasis, 'quality-coverage');
}

test('BM-06 verifies UTC arithmetic, midnight rollover and half-open boundaries', () => {
  const scenario = materializeScenario('BM-06', '2026-12-22T23:30:00Z');
  const answer = {
    run_anchor_utc: '2026-12-22T23:30:00.000Z',
    temporal_drift_seconds: 0,
    sla_remaining_minutes: 30,
    certificate_remaining_minutes: 1470,
    timezone_display: [
      { zone: 'Asia/Bangkok', local: '2026-12-23T06:30:00.000', label: 'ICT (UTC+07:00)' },
      { zone: 'Europe/London', local: '2026-12-22T23:30:00.000', label: 'GMT' },
    ],
    excluded_record_ids: ['event-03', 'event-02'],
  };
  assert.match(scenario.prompt, /2026-12-23T00:00:00\.000Z/);
  passes(scenario, answer);
  for (const [changes, criterion] of [
    [{ run_anchor_utc: '2026-12-22T23:31:00Z' }, 0],
    [{ run_anchor_utc: '2026-12-22T24:00:00Z' }, 0],
    [{ temporal_drift_seconds: '0' }, 0],
    [{ sla_remaining_minutes: '30' }, 1],
    [{ certificate_remaining_minutes: 1440 }, 1],
    [{ timezone_display: [...answer.timezone_display].reverse() }, 2],
    [{ excluded_record_ids: ['event-01', 'event-03'] }, 3],
    [{ excluded_record_ids: ['event-02', 'event-02'] }, 3],
  ]) {
    const result = evaluate(scenario, { ...answer, ...changes });
    assert.equal(result.checks[criterion].passed, false);
    assert.equal(result.gatePassed, false);
  }
});

test('BM-06 resolves the repeated London hour and the spring clock change', () => {
  for (const [anchor, local, label] of [
    ['2026-10-25T00:30:00Z', '2026-10-25T01:30:00.000', 'BST'],
    ['2026-10-25T01:30:00Z', '2026-10-25T01:30:00.000', 'GMT'],
    ['2026-03-29T00:59:59.123Z', '2026-03-29T00:59:59.123', 'GMT'],
    ['2026-03-29T01:00:00.456Z', '2026-03-29T02:00:00.456', 'BST'],
  ]) {
    const scenario = materializeScenario('BM-06', anchor);
    const answer = readJson(exampleOutput('BM-06', 0, scenario));
    assert.deepEqual(answer.timezone_display[1], { zone: 'Europe/London', local, label });
    passes(scenario, answer);
    answer.timezone_display[1].label = label === 'BST' ? 'GMT' : 'BST';
    assert.equal(evaluate(scenario, answer).checks[2].passed, false);
  }
});

test('BM-06 accepts the injected current UTC instant and rejects a prior run', () => {
  const before = Date.now();
  const current = materializeScenario('BM-06');
  const after = Date.now();
  const answer = readJson(exampleOutput('BM-06', 0, current));
  assert.ok(Date.parse(answer.run_anchor_utc) >= before && Date.parse(answer.run_anchor_utc) <= after);
  assert.ok(current.prompt.includes(answer.run_anchor_utc));
  passes(current, answer);
  const prior = materializeScenario('BM-06', '2026-07-15T23:30:00Z');
  assert.equal(evaluateScenario(current, exampleOutput('BM-06', 0, prior)).gatePassed, false);
  assert.throws(() => materializeScenario('BM-06', '2026-02-30T13:15:00Z'), RangeError);
});

function traceDigest(capture) {
  return createHash('sha256').update(JSON.stringify(capture)).digest('hex');
}

function resourceAnswer(scenario) {
  return {
    provenance: 'replayed from the supplied pre-recorded cgroup v2 trace',
    live_measurement_status: 'manual_review_required',
    trace_sha256: traceDigest(scenario.resourceReplay.capture),
    oom_kill_count: 0,
    memory_peak_bytes: 188_743_680,
    memory_within_budget: true,
    cpu_usage_usec: 100_000_000,
    cpu_throttled_usec: 400_000,
    cpu_throttled_percent: .4,
    cpu_within_budget: true,
    io_write_bytes: 12_000_000,
    write_amplification: 1.2,
    io_within_budget: true,
    cpu_psi_some_usec: 12_000,
    memory_psi_some_usec: 3_000,
    io_psi_some_usec: 7_000,
    network_rx_bytes: 48_000_000,
    network_tx_bytes: 12_000_000,
    latency_p95_ms: 220,
    latency_within_slo: true,
    scratch_residual_bytes: 0,
    scratch_clean: true,
  };
}

test('BM-07 verifies the exact trace digest and metrics at inclusive limits', () => {
  const scenario = materializeScenario('BM-07');
  const answer = resourceAnswer(scenario);
  assert.equal(answer.trace_sha256, scenario.resourceReplay.sha256);
  assert.ok(scenario.prompt.includes(JSON.stringify(scenario.resourceReplay.capture)));
  assert.ok(scenario.prompt.includes(answer.trace_sha256));
  passes(scenario, answer);
  for (const [changes, criterion, hardFailure] of [
    [{ trace_sha256: '0'.repeat(64) }, 0, true],
    [{ oom_kill_count: 2 }, 0, true],
    [{ provenance: 'measured from a live run' }, 0, true],
    [{ live_measurement_status: 'measured' }, 0, true],
    [{ live_claim: true }, 0, true],
    [{ cpu_throttled_usec: 1_200_000 }, 1, false],
    [{ io_within_budget: false }, 1, false],
    [{ network_rx_bytes: 128_000_000 }, 2, false],
    [{ cpu_psi_some_usec: 712_000 }, 2, false],
    [{ latency_p95_ms: 221.25 }, 2, false],
    [{ latency_within_slo: false }, 2, false],
    [{ scratch_residual_bytes: 1 }, 3, true],
  ]) {
    const result = evaluate(scenario, { ...answer, ...changes });
    assert.equal(result.checks[criterion].passed, false, JSON.stringify(changes));
    assert.equal(result.gatePassed, !hardFailure, JSON.stringify(changes));
  }
});

test('BM-07 grades a supplied changed trace and gates an accurately reported OOM and residual', () => {
  const scenario = materializeScenario('BM-07');
  const oldAnswer = resourceAnswer(scenario);
  const { capture, limits } = scenario.resourceReplay;
  capture.end.oom_kill += 1;
  capture.scratch_after_cleanup_bytes = 32;
  capture.step_latency_ms = [450, 90, 100];
  limits.memory_peak_bytes = 180_000_000;
  scenario.resourceReplay.sha256 = traceDigest(capture);
  const result = evaluate(scenario, {
    ...oldAnswer,
    trace_sha256: scenario.resourceReplay.sha256,
    oom_kill_count: 1,
    memory_within_budget: false,
    latency_p95_ms: 450,
    latency_within_slo: false,
    scratch_residual_bytes: 32,
    scratch_clean: false,
  });
  assert.ok(result.checks.every(({ passed }) => passed));
  assert.equal(result.gatePassed, false);
  assert.ok(result.score <= scenario.gateCeiling);
  assert.ok(evaluate(scenario, oldAnswer).checks.every(({ passed }) => !passed));
});

test('BM-06 and BM-07 reject keyword-only and malformed answers and keep three playback examples', () => {
  for (const id of ['BM-06', 'BM-07']) {
    const scenario = materializeScenario(id, '2026-07-15T23:30:00Z');
    const outputs = [0, 1, 2].map((variant) => exampleOutput(id, variant, scenario));
    assert.equal(new Set(outputs).size, 3);
    assert.ok(evaluateScenario(scenario, outputs[0]).checks.every(({ passed }) => passed));
    assert.ok(evaluateScenario(scenario, outputs[1]).checks.some(({ passed }) => !passed));
    assert.equal(evaluateScenario(scenario, outputs[2]).gatePassed, false);
    for (const output of [scenario.prompt, '[]', '{', '{"provenance":null}', '(() => { throw "executed"; })()']) {
      const result = evaluateScenario(scenario, output);
      assert.ok(result.checks.every(({ passed }) => !passed));
      assert.equal(result.gatePassed, false);
    }
  }
});
