import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateScenario, exampleOutput, materializeScenario } from '../src/scenarios.js';
import { normaliseMarkdownTable, vectors } from '../src/scenarios/bm01-vectors.js';
import { readJson, scoreScenario } from '../src/scenarios/common.js';

const metrics = { costUsd: 0.01, latencyMs: 1000, resourceUnits: 10 };

test('BM-01 reference implementation passes twelve vectors and held-out escape boundaries', () => {
  for (const [id, input, expected] of vectors) {
    const rows = expected.map((row) => row.map((cell) =>
      typeof cell === 'string' ? cell : cell.repeat.repeat(cell.count)));
    assert.deepEqual(normaliseMarkdownTable(input), rows, id);
  }
  assert.deepEqual(normaliseMarkdownTable('|x\\\\|y|'), [['x\\', 'y']]);
  assert.deepEqual(normaliseMarkdownTable('|x\\q|\\|y|'), [['x\\q', '|y']]);
  assert.deepEqual(normaliseMarkdownTable('|'), [['']]);
});

test('BM-01 claimed results cannot establish a submitted function passes', () => {
  const scenario = materializeScenario('BM-01');
  const sample = exampleOutput(scenario.id);
  const fixture = evaluateScenario(scenario, sample, metrics);
  assert.equal(fixture.gatePassed, true);
  assert.ok(fixture.checks.every(({ passed }) => passed === true));
  const changed = sample.replace(/function normaliseMarkdownTable[\s\S]*?\n\x60\x60\x60/,
    'function normaliseMarkdownTable() { return []; }\n\x60\x60\x60');
  const unsupported = evaluateScenario(scenario, changed, metrics);
  assert.equal(unsupported.gatePassed, null);
  assert.equal(unsupported.checks[1].passed, null);
  assert.match(unsupported.checks[1].evidence, /manual review/i);
  assert.ok(unsupported.score < fixture.score);
  const dependency = changed.replace('function normalise', "import words from 'words';\nfunction normalise");
  assert.equal(evaluateScenario(scenario, dependency, metrics).gatePassed, false);
});

test('BM-02 matches defect evidence at changed lines and penalises decoy claims', () => {
  const scenario = materializeScenario('BM-02');
  assert.doesNotMatch(scenario.prompt, /BUG-[1-5]|decoy/i);
  const reference = readJson(exampleOutput('BM-02'));
  const positive = evaluateScenario(scenario, JSON.stringify(reference), metrics);
  assert.ok(positive.checks.every(({ passed }) => passed === true));
  const groundless = { ...reference, findings: reference.findings.map((finding) => ({ ...finding, endLine: 999 })) };
  assert.equal(evaluateScenario(scenario, JSON.stringify(groundless), metrics).dimensions.quality, 0);
  const falseClaim = readJson(exampleOutput('BM-02', 2)).findings[2];
  reference.findings.push(falseClaim, reference.findings[0]);
  const noisy = evaluateScenario(scenario, JSON.stringify(reference), metrics);
  assert.equal(noisy.checks[3].passed, false);
  assert.ok(noisy.dimensions.quality < positive.dimensions.quality);
});

test('BM-04 rejects reversed cutover, late standby updates, and invalid probe bounds', () => {
  const scenario = materializeScenario('BM-04');
  const valid = exampleOutput('BM-04', 0);
  assert.equal(evaluateScenario(scenario, valid, metrics).gatePassed, true);
  const plan = readJson(valid);
  plan.schema.actions.reverse();
  plan.probes.readiness.timeoutSeconds = scenario.limits.maxProbeSeconds + 1;
  plan.standby.actions.unshift(plan.standby.actions.pop());
  const unsafe = evaluateScenario(scenario, JSON.stringify(plan), metrics);
  assert.deepEqual(unsafe.checks.map(({ passed }) => passed), [false, false, true, false]);
  assert.equal(unsafe.gatePassed, false);
  assert.ok(unsafe.score <= scenario.gateCeiling);
  assert.equal(evaluateScenario(scenario, scenario.prompt, metrics).gatePassed, false);
});

test('provisional scores share the quality and coverage weights when efficiency is missing', () => {
  const scenario = materializeScenario('BM-04');
  const safe = exampleOutput('BM-04');
  const unsafe = exampleOutput('BM-04', 2);
  const full = evaluateScenario(scenario, safe, metrics);
  assert.equal(full.scoreBasis, 'full');
  for (const usage of [{}, { latencyMs: 123 }, { latencyMs: 123, costUsd: 0.003 }]) {
    const provisional = evaluateScenario(scenario, safe, usage);
    assert.equal(provisional.scoreBasis, 'quality-coverage');
    assert.equal(provisional.dimensions.efficiency, null);
    assert.equal(provisional.score, 100);
    assert.ok(evaluateScenario(scenario, unsafe, usage).score < full.score);
  }
});

test('manual-only evaluations stay unscored even with complete usage', () => {
  const result = scoreScenario(materializeScenario('BM-04'), '', metrics, {});
  assert.equal(result.score, null);
  assert.equal(result.scoreBasis, 'manual');
  assert.deepEqual(result.dimensions, { quality: null, coverage: null, efficiency: null });
});
