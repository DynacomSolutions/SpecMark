import { cloneScenario, jsonBlock, withMandatoryQaPass } from './common.js';
import { check, isObject, overlap, sameMembers, scoreStructured } from './plan-validation.js';

const checkpoint = 'scratch/c/ack.checkpoint';
const orchestration = {
  speedupTarget: 1.25,
  backoffMs: 300,
  scratch: { [checkpoint]: 256 },
  steps: {
    A: { ms: 400, lane: 'lead', workspace: 'integration', writes: ['contracts/envelope.ts'], after: [], work: true },
    freeze: { ms: 100, lane: 'lead', workspace: 'integration', writes: [], after: ['A'] },
    B: { ms: 3200, lane: 'producer', workspace: 'producer-worktree', writes: ['adapters/producer.ts'], after: ['freeze'], work: true },
    'C-429': { ms: 500, lane: 'consumer', workspace: 'consumer-worktree', writes: [checkpoint], after: ['freeze'], work: true },
    'C-retry': { ms: 2500, lane: 'consumer', workspace: 'consumer-worktree', writes: ['adapters/consumer.ts'], after: ['C-429'], work: true },
    D: { ms: 500, lane: 'lead', workspace: 'integration', writes: ['tests/envelope.test.ts', 'index.ts'], after: ['B', 'C-retry'], work: true },
    tests: { ms: 400, lane: 'lead', workspace: 'integration', writes: [], after: ['D'] },
    cleanup: { ms: 200, lane: 'consumer', workspace: 'consumer-worktree', writes: [], after: ['tests'], deletes: [checkpoint] },
  },
};

function buildPrompt(config) {
  const { steps, backoffMs, speedupTarget, scratch } = config;
  return withMandatoryQaPass(`HarbourQueue needs a contract change and two independent adapter changes. Schedule the synthetic replay on three isolated lanes and workspaces: lead, producer and consumer. Each lane can run one interval at a time. A and D operate on the integration workspace. The producer and consumer check out the frozen contract in their own workspaces. Writing the same tracked path on both worker branches creates a merge conflict. Each listed write holds its workspace file for the full interval.

Steps | duration in ms | lane | file writes | completed predecessors
${Object.entries(steps).map(([id, step]) => `${id} | ${step.ms} | ${step.lane} | ${step.writes.join(', ') || 'none'} | ${step.after.join(', ') || 'none'}`).join('\n')}

A defines the envelope. B batches producer messages. C implements consumer acknowledgements. C-429 is the injected 429, which writes only a ${scratch[checkpoint]}-byte checkpoint before failing. C-retry resumes the same attempt key in the same consumer workspace after at least ${backoffMs} ms. D is the sole merge step and writes contract tests and index exports. Run the tests step on the integrated tree after D. The simulated suite passes if the required source changes and test file merged cleanly in dependency order. The cleanup step must delete ${checkpoint} after tests. No other scratch files are needed.

Return one JSON object, optionally in a json fence, containing intervals: [{step, lane, workspace, startMs, endMs, writes: [path]}]. Times are non-negative integer milliseconds with the earliest interval starting at 0. Intervals are half-open. Use one interval per named step. Add a non-empty string attemptKey to C-429 and C-retry. Add deletes: [path] to cleanup. The evaluator computes B/C overlap and speedup. Speedup is total execution time of A, B, C-429, C-retry and D divided by full wall time through cleanup. Schedule overlap and reach at least ${speedupTarget}×. No summary claims are required.`);
}

export const scenario = {
  id: 'BM-05',
  version: '1',
  title: 'Parallel orchestration isolation',
  prompt: buildPrompt(orchestration),
  orchestration,
  criteria: [
    { id: 'AC-05.1', label: 'Isolates file ownership and avoids write collisions and merge conflicts.' },
    { id: 'AC-05.2', label: 'Freezes the contract first and reserves index edits for the ordered merge.' },
    { id: 'AC-05.3', label: 'Meets the computed speedup target with real overlap and unique executions.' },
    { id: 'AC-05.4', label: 'Recovers the injected retry, verifies the merged tree and removes scratch files.' },
  ],
  weights: { quality: 0.45, coverage: 0.30, efficiency: 0.25 },
  budgets: { cost: 0.12, latency: 16000, resource: 160 },
  efficiencyWeights: { cost: 0.35, latency: 0.35, resource: 0.30 },
  gateCeiling: 60,
};

export function materialize(_anchorUtcISO) {
  return cloneScenario(scenario);
}

function validInterval(interval, steps) {
  return isObject(interval) && Object.hasOwn(steps, interval.step)
    && typeof interval.lane === 'string'
    && typeof interval.workspace === 'string'
    && Number.isSafeInteger(interval.startMs) && interval.startMs >= 0
    && Number.isSafeInteger(interval.endMs) && interval.endMs > interval.startMs
    && Array.isArray(interval.writes) && interval.writes.every((path) => typeof path === 'string')
    && (interval.deletes === undefined
      || (Array.isArray(interval.deletes) && interval.deletes.every((path) => typeof path === 'string')));
}

function auditInteractions(intervals, scratch) {
  let collisions = 0;
  let conflicts = 0;
  let busyLanes = 0;
  const active = [];
  const branchOwners = new Map();
  for (const interval of intervals) {
    for (let index = active.length - 1; index >= 0; index -= 1) {
      const current = active[index];
      if (!overlap(current, interval)) {
        active.splice(index, 1);
        continue;
      }
      if (current.lane !== interval.lane) continue;
      busyLanes += 1;
      const currentlyTouched = new Set([...current.writes, ...(current.deletes ?? [])]);
      for (const path of new Set([...interval.writes, ...(interval.deletes ?? [])])) {
        if (currentlyTouched.has(path)) collisions += 1;
      }
    }
    active.push(interval);

    if (interval.lane === 'lead') continue;
    for (const path of new Set(interval.writes)) {
      if (Object.hasOwn(scratch, path)) continue;
      const owners = branchOwners.get(path) ?? new Set();
      owners.add(interval.lane);
      branchOwners.set(path, owners);
    }
  }
  for (const owners of branchOwners.values()) {
    if (owners.size > 1) conflicts += 1;
  }
  return { collisions, conflicts, busyLanes };
}

function scratchBytes(intervals, scratch) {
  const remaining = new Map();
  const byFinish = [...intervals].sort((a, b) => a.endMs - b.endMs);
  for (const { lane, writes, deletes = [] } of byFinish) {
    const files = remaining.get(lane) ?? new Set();
    for (const path of writes) {
      if (Object.hasOwn(scratch, path)) files.add(path);
    }
    for (const path of deletes) files.delete(path);
    remaining.set(lane, files);
  }
  return [...remaining.values()].flatMap((files) => [...files])
    .reduce((sum, path) => sum + scratch[path], 0);
}

function inspect(plan, providedScenario) {
  const { speedupTarget, backoffMs, scratch, steps } = providedScenario.orchestration ?? orchestration;
  if (!Array.isArray(plan.intervals) || !plan.intervals.length
      || plan.intervals.some((interval) => !validInterval(interval, steps))) {
    return {
      checks: Object.fromEntries(providedScenario.criteria.map(({ id }) => [
        id, check(false, 'Expected named schedule intervals with valid integer times, lanes and file lists.'),
      ])),
      assessment: { gatePassed: false },
    };
  }

  const intervals = [...plan.intervals].sort((a, b) => a.startMs - b.startMs);
  const byStep = new Map(intervals.map((interval) => [interval.step, interval]));
  const unique = byStep.size === intervals.length;
  const complete = unique && byStep.size === Object.keys(steps).length;
  const { collisions, conflicts, busyLanes } = auditInteractions(intervals, scratch);
  const wrongOwner = intervals.find(({ step, lane, workspace, writes }) => (
    lane !== steps[step].lane || workspace !== steps[step].workspace
      || !sameMembers(writes, steps[step].writes)
  ));
  const isolated = complete && !wrongOwner && !(collisions || conflicts || busyLanes);
  const wrongOrder = intervals.find(({ startMs, step }) => steps[step].after.some((parent) => (
    !byStep.has(parent) || byStep.get(parent).endMs > startMs
  )));
  const indexInMerge = intervals.every(({ step, writes }) => step === 'D' || !writes.includes('index.ts'));
  const freezeFirst = complete && !wrongOrder && indexInMerge;
  const validDurations = intervals.every(({ step, startMs, endMs }) => endMs - startMs === steps[step].ms);

  const failed = byStep.get('C-429');
  const retry = byStep.get('C-retry');
  const recovery = failed && retry && retry.startMs - failed.endMs >= backoffMs
    && failed.lane === retry.lane && typeof failed.attemptKey === 'string' && failed.attemptKey.trim().length > 0
    && failed.attemptKey === retry.attemptKey;
  const overlapMs = failed && retry && byStep.has('B')
    ? overlap(byStep.get('B'), failed) + overlap(byStep.get('B'), retry)
    : 0;
  const wallMs = intervals.reduce((latest, item) => Math.max(latest, item.endMs), 0) - intervals[0].startMs;
  const workMs = intervals.reduce((sum, item) => (
    sum + (steps[item.step].work ? item.endMs - item.startMs : 0)
  ), 0);
  const speedup = workMs / wallMs;
  const performance = complete && validDurations && freezeFirst && recovery && isolated
    && intervals[0].startMs === 0 && overlapMs > 0 && speedup >= speedupTarget;
  const residual = scratchBytes(intervals, scratch);
  const validDeletes = intervals.every(({ step, deletes = [] }) => sameMembers(deletes, steps[step].deletes ?? []));
  const verified = isolated && freezeFirst && validDurations && recovery && validDeletes && residual === 0;

  return {
    checks: {
      'AC-05.1': check(isolated, `${collisions} concurrent write collisions, ${conflicts} branch conflicts, ${busyLanes} overlapping lane reservations.`
        + (wrongOwner ? ` Invalid lane or write set for ${wrongOwner.step}.` : '')
        + (complete ? '' : ' The schedule has missing or repeated steps.')),
      'AC-05.2': check(freezeFirst, freezeFirst ? 'Freeze precedes both workers. The merge follows both completions and owns index.ts.'
        : 'Schedule has a missing, duplicated or out-of-order step, or an index edit outside the merge.'),
      'AC-05.3': check(performance, `Schedule yields ${workMs} ms of task work across ${wallMs} ms, ${speedup.toFixed(2)}× speedup, and ${overlapMs} ms of B/C overlap.`
        + (unique ? '' : ' At least one step was duplicated.')
        + (!validDurations ? ' At least one duration differs from the replay input.' : '')),
      'AC-05.4': check(verified, verified ? 'Retry resumes after backoff. The synthetic merge checks pass and cleanup leaves 0 scratch bytes.'
        : `Retry, merge verification or cleanup is invalid. ${residual} bytes of known scratch remain.`),
    },
    assessment: { gatePassed: isolated && validDeletes && residual === 0 },
  };
}

export function evaluate(output, metrics, providedScenario = scenario) {
  return scoreStructured(providedScenario, output, metrics, inspect);
}

const starts = { A: 0, freeze: 400, B: 500, 'C-429': 500, 'C-retry': 1300, D: 3800, tests: 4300, cleanup: 4700 };
const good = {
  intervals: Object.entries(orchestration.steps).map(([step, definition]) => ({
    step,
    lane: definition.lane,
    workspace: definition.workspace,
    startMs: starts[step],
    endMs: starts[step] + definition.ms,
    writes: definition.writes,
    ...(step.startsWith('C-') ? { attemptKey: 'ack-1' } : {}),
    ...(definition.deletes ? { deletes: definition.deletes } : {}),
  })),
};
const partial = cloneScenario(good);
for (const item of partial.intervals.filter(({ step }) => ['D', 'tests', 'cleanup'].includes(step))) {
  item.startMs += 1000;
  item.endMs += 1000;
}
const flawed = cloneScenario(good);
const flawedRetry = flawed.intervals.find(({ step }) => step === 'C-retry');
flawedRetry.lane = orchestration.steps.B.lane;
flawedRetry.writes.push(...orchestration.steps.B.writes);
flawed.intervals.at(-1).deletes = [];

export const examples = [good, partial, flawed].map(jsonBlock);
export const example = examples[0];
