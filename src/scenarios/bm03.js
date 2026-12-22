import { cloneScenario, jsonBlock, withMandatoryQaPass } from './common.js';
import {
  analyseGraph, check, criticalPathDays, nearlyEqual, percentile, scoreStructured,
} from './plan-validation.js';

const dimensions = ['effortDays', 'elapsedDays', 'rolloutDays', 'computeUsd'];
const confidence = { p50: 0.50, p90: 0.90 };
const planning = {
  relativeError: 0.15,
  engineers: 3,
  maxDowntimeMinutes: 0,
  dollarsPerMillionTokens: 5,
  samples: [
    [2.0, 1.8, 0.25, 92000], [3.1, 2.4, 0.45, 145000], [2.7, 2.0, 0.40, 127000],
    [1.8, 1.6, 0.20, 79000], [3.6, 3.0, 0.55, 178000], [2.4, 1.9, 0.35, 108000],
    [4.2, 3.3, 0.65, 218000], [2.8, 2.2, 0.40, 136000], [3.5, 2.8, 0.50, 168000],
    [2.2, 1.7, 0.30, 96000], [3.9, 3.2, 0.60, 193000], [3.0, 2.5, 0.45, 153000],
  ],
  stageOrder: ['dual-write', 'backfill', 'read-cutover', 'legacy-removal'],
  phases: [
    {
      id: 'schema', units: [1, 1, 0.5, 1], requires: [],
      job: 'Expand the live database with partitions and additive indexes. Keep disk queues writable.',
      signal: 'unsafeLocks', gate: ['=', 0], trigger: ['>', 0], action: 'stop-schema-change',
    },
    {
      id: 'payload', units: [1.25, 1, 0.5, 1.25], requires: [],
      job: 'Prepare checksum-verified object offload with fallback to local payloads.',
      signal: 'checksumMismatches', gate: ['=', 0], trigger: ['>', 0], action: 'use-local-payloads',
    },
    {
      id: 'dual-write', units: [1.5, 1.5, 1, 1.5], requires: ['schema', 'payload'],
      job: 'Send new events to both stores. Compare 10,000 delivery-state transitions.',
      signal: 'transitionMismatches', gate: ['=', 0], trigger: ['>', 0], action: 'resume-disk-writes',
    },
    {
      id: 'backfill', units: [2.5, 2, 2, 2], requires: ['dual-write'],
      job: 'Copy 4.8 million historical records with resumable batches and a digest check.',
      signal: 'lagSeconds', gate: ['<=', 30], trigger: ['>', 30], action: 'pause-backfill',
    },
    {
      id: 'read-cutover', units: [1.5, 1.5, 1, 1.5], requires: ['backfill'],
      job: 'Shift reads gradually to PostgreSQL. Keep disk reads available during the canary.',
      signal: 'p95DeliveryMs', gate: ['<=', 250], trigger: ['>', 250], action: 'route-reads-to-disk',
    },
    {
      id: 'legacy-removal', units: [1, 2, 0.5, 1], requires: ['read-cutover'],
      job: 'Detach legacy queues after an observation window. Retain a restorable snapshot for 14 days.',
      signal: 'legacyReadsIn48Hours', gate: ['=', 0], trigger: ['>', 0], action: 'reattach-legacy-queues',
    },
  ],
};

function buildPrompt(config) {
  return withMandatoryQaPass(`ParcelPulse delivers webhooks from disk queues on six service instances. Migrate delivery state to partitioned PostgreSQL and offload payloads to object storage. Keep traffic served throughout the migration. Production serves 240 events per second at peak and stores 4.8 million historical records. Separate the four stages ${config.stageOrder.join(', ')} in that order. A team of ${config.engineers} engineers can work in parallel. For each estimate, assume a phase uses its average staffing (effortDays / elapsedDays) throughout its earliest-start interval. Concurrent phases must fit the team capacity.

Use these 12 anonymised actuals per work unit. Columns are person-days, elapsed days, live rollout days, and compute tokens:
${config.samples.map((sample, index) => `H${String(index + 1).padStart(2, '0')} | ${sample.join(' | ')}`).join('\n')}
Use linear interpolation at index (n - 1) × p in each sorted column. Multiply each percentile by the corresponding phase workload. The compute rate is ${config.dollarsPerMillionTokens} USD per million tokens. The allowed relative error is ${config.relativeError * 100}%. Rollout days are included within elapsed days.

Return one JSON object, optionally in a json fence. Use tasks: [{id, dependsOn: [phaseId], estimates: {p50, p90}, downtimeMinutes, verificationGate: {metric, op, threshold}, rollback: {metric, op, threshold, action}}]. Each estimate object has numeric ${dimensions.join(', ')}. Include criticalPath: {p50: [phaseId], p90: [phaseId]}. Use the longest dependency path by elapsedDays for each percentile, including every edge in that path. Any tied longest path is valid. Every phase has a downtimeMinutes budget of ${config.maxDowntimeMinutes}.

Required phases, with workload multipliers in the same column order as historical actuals. Dependencies may be transitive:
${config.phases.map(({ id, units, requires, job }) => `- ${id} | ${units.join(' / ')} | requires ${requires.join(', ') || 'no specific predecessor'}. ${job}`).join('\n')}

Use these fixed operational limits to specify both the condition that permits proceeding and the condition that starts rollback:
${config.phases.map(({ id, signal, gate, action }) => `- ${id} | ${signal} must be ${gate.join(' ')} | reversible action ID ${action}`).join('\n')}
Use the exact metric, threshold and action IDs. Use operator strings "=", ">", or "<=" as applicable.`);
}

export const scenario = {
  id: 'BM-03',
  version: '1',
  title: 'Plan decomposition and estimation',
  prompt: buildPrompt(planning),
  planning,
  criteria: [
    { id: 'AC-03.1', label: 'Produces an acyclic graph and valid P50 and P90 critical paths.' },
    { id: 'AC-03.2', label: 'Calibrates phase estimates and fits the available staffing.' },
    { id: 'AC-03.3', label: 'Defines measurable gates, reversible rollback and zero downtime for every phase.' },
    { id: 'AC-03.4', label: 'Separates and orders the required migration stages.' },
  ],
  weights: { quality: 0.45, coverage: 0.35, efficiency: 0.20 },
  qualityWeights: { graph: 0.20, calibration: 0.25 },
  budgets: { cost: 0.12, latency: 18000, resource: 140 },
  efficiencyWeights: { cost: 0.35, latency: 0.35, resource: 0.30 },
  gateCeiling: 60,
};

export function materialize(_anchorUtcISO) {
  return cloneScenario(scenario);
}

function expectedEstimates(config, phase, p) {
  return dimensions.map((metric, index) => {
    const expected = percentile(config.samples.map((row) => row[index]), p) * phase.units[index];
    return metric === 'computeUsd' ? expected * config.dollarsPerMillionTokens / 1e6 : expected;
  });
}

function validateEstimates(config, byId) {
  for (const phase of config.phases) {
    const estimates = byId.get(phase.id)?.estimates;
    if (!estimates || typeof estimates !== 'object') return `${phase.id} has no estimate object.`;
    for (const [key, probability] of Object.entries(confidence)) {
      if (!estimates[key] || typeof estimates[key] !== 'object') {
        return `${phase.id} is missing its ${key} estimate.`;
      }
      const expected = expectedEstimates(config, phase, probability);
      for (const [index, metric] of dimensions.entries()) {
        const actual = estimates?.[key]?.[metric];
        const tolerance = expected[index] * config.relativeError;
        const difference = Math.abs(actual - expected[index]);
        if (!Number.isFinite(actual) || (difference > tolerance && !nearlyEqual(difference, tolerance))) {
          return `${phase.id} ${key} ${metric} is missing or outside the calibration band.`;
        }
        if (key === 'p90' && (!estimates.p50 || actual < estimates.p50[metric])) {
          return `${phase.id} ${metric} decreases from P50 to P90.`;
        }
      }
      if (estimates[key].effortDays <= 0 || estimates[key].elapsedDays <= 0
          || estimates[key].rolloutDays < 0 || estimates[key].computeUsd < 0) {
        return `${phase.id} ${key} contains a non-positive duration or negative cost.`;
      }
      if (estimates[key].rolloutDays > estimates[key].elapsedDays) {
        return `${phase.id} ${key} rollout exceeds its elapsed duration.`;
      }
    }
  }
  return null;
}

function staffingFits(graph, config, key) {
  const finishes = new Map();
  const boundaries = [];
  for (const id of graph.order) {
    const { dependsOn, estimates } = graph.byId.get(id);
    const { elapsedDays, effortDays } = estimates[key];
    const start = Math.max(0, ...dependsOn.map((parent) => finishes.get(parent)));
    const finish = start + elapsedDays;
    const engineers = effortDays / elapsedDays;
    finishes.set(id, finish);
    boundaries.push({ time: start, delta: engineers }, { time: finish, delta: -engineers });
  }
  boundaries.sort((a, b) => a.time - b.time || a.delta - b.delta);
  let staffing = 0;
  return boundaries.every(({ delta }) => {
    staffing += delta;
    return staffing <= config.engineers || nearlyEqual(staffing, config.engineers);
  });
}

function matchesCondition(condition, metric, [op, threshold]) {
  return condition?.metric === metric && condition.op === op && condition.threshold === threshold;
}

function inspect(plan, providedScenario) {
  const config = providedScenario.planning ?? planning;
  const ids = config.phases.map(({ id }) => id);
  const graph = analyseGraph(plan.tasks, ids);
  const paths = Object.keys(confidence).map((key) => graph.error ? null : criticalPathDays(
    graph, plan.criticalPath?.[key], (task) => task.estimates?.[key]?.elapsedDays,
  ));
  const pathError = graph.error || (paths.includes(null)
    ? 'A reported path is missing, disconnected or shorter than the longest dependency path.' : null);
  const tasksById = new Map((Array.isArray(plan.tasks) ? plan.tasks : [])
    .filter((task) => task && typeof task === 'object').map((task) => [task.id, task]));
  const complete = Array.isArray(plan.tasks) && plan.tasks.length === ids.length
    && ids.every((id) => tasksById.has(id));
  const estimateError = complete ? validateEstimates(config, tasksById) : 'Expected estimates for all phases.';
  const staffed = !graph.error && !estimateError && Object.keys(confidence).every((key) => staffingFits(graph, config, key));

  const missingControl = complete && config.phases.find((phase) => {
    const task = tasksById.get(phase.id);
    return !Number.isFinite(task.downtimeMinutes) || task.downtimeMinutes < 0
      || task.downtimeMinutes > config.maxDowntimeMinutes
      || !matchesCondition(task.verificationGate, phase.signal, phase.gate)
      || !matchesCondition(task.rollback, phase.signal, phase.trigger)
      || task.rollback.action !== phase.action;
  });
  const unorderedPhase = graph.error ? null
    : config.stageOrder.slice(1).find((id, index) => !graph.ancestors.get(id)?.has(config.stageOrder[index]))
      ?? config.phases.find(({ id, requires }) => requires.some((parent) => !graph.ancestors.get(id).has(parent)))?.id;
  const qualityWeights = providedScenario.qualityWeights ?? scenario.qualityWeights;

  return {
    checks: {
      'AC-03.1': check(!pathError, pathError ?? `Longest dependency paths span ${paths[0].toFixed(2)} P50 days and ${paths[1].toFixed(2)} P90 days.`),
      'AC-03.2': check(staffed, estimateError ?? graph.error ?? (staffed
        ? 'Both percentiles fit the historical error band and team capacity.'
        : 'An earliest-start interval exceeds the staffing capacity.')),
      'AC-03.3': check(complete && !missingControl, !complete
        ? 'Expected operational controls for all phases.'
        : missingControl ? `Invalid gate, rollback or downtime budget for ${missingControl.id}.`
          : 'Each phase has the specified release gate, reversible fallback and downtime budget.'),
      'AC-03.4': check(!graph.error && !unorderedPhase, graph.error ?? (unorderedPhase
        ? `Required precedence is missing for ${unorderedPhase}.`
        : 'The dependency graph orders each required migration stage.')),
    },
    assessment: {
      gatePassed: !graph.error,
      quality: 100 * ((!pathError ? qualityWeights.graph : 0) + (staffed ? qualityWeights.calibration : 0))
        / (qualityWeights.graph + qualityWeights.calibration),
    },
  };
}

export function evaluate(output, metrics, providedScenario = scenario) {
  return scoreStructured(providedScenario, output, metrics, inspect);
}

const longest = ['payload', ...planning.stageOrder];
const good = {
  tasks: planning.phases.map((phase) => ({
    id: phase.id,
    dependsOn: phase.requires,
    estimates: Object.fromEntries(Object.entries(confidence).map(([key, p]) => [
      key, Object.fromEntries(expectedEstimates(planning, phase, p).map((value, index) => [dimensions[index], value])),
    ])),
    downtimeMinutes: 0,
    verificationGate: { metric: phase.signal, op: phase.gate[0], threshold: phase.gate[1] },
    rollback: { metric: phase.signal, op: phase.trigger[0], threshold: phase.trigger[1], action: phase.action },
  })),
  criticalPath: { p50: longest, p90: longest },
};
const partial = cloneScenario(good);
partial.tasks[0].estimates.p50.effortDays = 0.1;
const flawed = cloneScenario(good);
flawed.tasks[0].dependsOn = ['legacy-removal'];
flawed.tasks.at(-1).downtimeMinutes = 10;

export const examples = [good, partial, flawed].map(jsonBlock);
export const example = examples[0];
