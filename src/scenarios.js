import * as bm01 from './scenarios/bm01.js';
import * as bm02 from './scenarios/bm02.js';
import * as bm03 from './scenarios/bm03.js';
import * as bm04 from './scenarios/bm04.js';
import * as bm05 from './scenarios/bm05.js';
import * as bm06 from './scenarios/bm06.js';
import * as bm07 from './scenarios/bm07.js';
import * as bm08 from './scenarios/bm08.js';
import { cloneScenario } from './scenarios/common.js';
import { creativeBenchmarks } from './scenarios/creative.js';

const modules = [bm01, bm02, bm03, bm04, bm05, bm06, bm07, bm08, ...creativeBenchmarks];
export const scenarios = modules.map(({ scenario }) => cloneScenario(scenario));
const byId = new Map(modules.map((module) => [module.scenario.id, module]));

const taskDetails = {
  'AC-01.1': ['Design trade-offs', 'Compare all three designs and assign their benefit and drawback codes in options.'],
  'AC-01.2': ['Primary inputs', 'Report the output for each of the twelve primary vectors in results.'],
  'AC-01.3': ['Boundary inputs', 'Report outputs for singlePipe, backslashParity, unknownEscape and interiorWhitespace in results.'],
  'AC-01.4': ['Design recommendation', 'Provide recommendation and an options entry for the chosen design so the links can be checked.'],
  'AC-02.1': ['High severity findings', 'Report high severity findings with their changed lines and failure triggers.'],
  'AC-02.2': ['Medium and low severity findings', 'Report medium and low severity findings with their changed lines and failure triggers.'],
  'AC-02.3': ['Proposed fixes', 'Identify each defect and supply a minimal fix that addresses its trigger.'],
  'AC-02.4': ['Finding accuracy', 'Provide findings supported by changed lines and demonstrated failure triggers.'],
  'AC-03.1': ['Dependencies and critical paths', 'Give phase dependencies, P50 and P90 elapsed days and both critical paths.'],
  'AC-03.2': ['Estimates and staffing', 'Give each phase dependency and its calibrated P50 and P90 estimates within team capacity.'],
  'AC-03.3': ['Rollout safeguards', 'Give downtime, verification and rollback fields for every phase.'],
  'AC-03.4': ['Migration stage order', 'Give every phase ID and its dependencies to show the required stage order.'],
  'AC-04.1': ['Online schema changes', 'Provide the schema plan with reader compatibility, lock and batch bounds, and lock-timeout handling.'],
  'AC-04.2': ['Health probes', 'Provide the probes plan with warm readiness, client-path liveness and timeouts.'],
  'AC-04.3': ['Shutdown and router retries', 'Provide the shutdown plan with drain order and router retry verification.'],
  'AC-04.4': ['Standby removal', 'Provide the standby plan with coordinated updates and health verification.'],
  'AC-05.1': ['File isolation', 'Provide the schedule intervals with lanes, workspaces and file writes for every step.'],
  'AC-05.2': ['Contract freeze and merge', 'Provide the schedule intervals showing the freeze, dependencies and index file ownership.'],
  'AC-05.3': ['Parallel speedup', 'Provide the complete timed schedule so overlap, unique execution and speedup can be measured.'],
  'AC-05.4': ['Retry, tests and cleanup', 'Provide the schedule with retry timing, attempt keys, integration tests and scratch deletions.'],
  'AC-06.1': ['UTC anchor', 'Report run_anchor_utc and temporal_drift_seconds.'],
  'AC-06.2': ['Remaining time', 'Calculate the SLA and certificate minutes remaining from the anchor.'],
  'AC-06.3': ['Local time display', 'Report timezone_display with the local timestamps and required zone labels in order.'],
  'AC-06.4': ['Active time window', 'Report excluded_record_ids using the supplied window boundaries.'],
  'AC-07.1': ['Trace provenance and OOM', 'Report the trace digest, provenance, live measurement status and OOM delta.'],
  'AC-07.2': ['Resource budgets', 'Report memory, CPU and I/O measurements with their budget decisions.'],
  'AC-07.3': ['Pressure, network and latency', 'Report PSI and network deltas, P95 latency and its SLO decision.'],
  'AC-07.4': ['Scratch cleanup', 'Report the scratch bytes remaining and the cleanup result.'],
  'AC-08.1': ['Release decision', 'Give the Decision line and its rationale using the release rule.'],
  'AC-08.2': ['QA results', 'Give the QA line with the check counts and current pass percentage.'],
  'AC-08.3': ['Handover actions', 'Give the action table with an owner and UTC time for each action.'],
  'AC-08.4': ['Support coverage', 'Give the Support coverage line using the supplied status.'],
};

export function scenarioParts(id) {
  const module = byId.get(id);
  if (!module) throw new RangeError(`Unknown scenario: ${id}`);
  if (module.parts) return module.parts.map(({ id, label, description }) => ({ id, label, description }));
  return module.scenario.criteria.map(({ id }) => {
    const [label, description] = taskDetails[id];
    return { id, label, description };
  });
}

export function materializeScenario(id, anchorUtcISO = new Date().toISOString(), partIds) {
  const module = byId.get(id);
  if (!module) throw new RangeError(`Unknown scenario: ${id}`);
  const scenario = module.materialize(anchorUtcISO);
  if (partIds === undefined) return scenario;
  const parts = scenarioParts(id);
  const selected = new Set(Array.isArray(partIds) ? partIds : []);
  const chosen = parts.filter(part => selected.has(part.id));
  if (chosen.length === 0 || chosen.length !== partIds.length) {
    throw new RangeError('Select distinct criterion IDs from the registered scenario.');
  }
  if (chosen.length === parts.length) return scenario;
  if (module.parts) return module.materialize(anchorUtcISO, chosen.map(part => part.id));
  return {
    ...scenario,
    partIds: chosen.map(part => part.id),
    criteria: scenario.criteria.filter(criterion => selected.has(criterion.id)),
    prompt: [
      scenario.prompt,
      'Selected tasks for this run. Complete only the tasks below, using the benchmark context, field formats and supporting evidence they require.',
      chosen.map(({ id, description }) => `- ${id} ${description}`).join('\n'),
    ].join('\n\n'),
  };
}

/**
 * scoreBasis is "full" with complete efficiency telemetry, "quality-coverage"
 * for a provisional score, "focused" for selected criteria, and "manual" if
 * automated evidence is unavailable.
 * Compare gate status first, then compare scores with the same basis.
 */
export function evaluateScenario(scenario, outputString, metrics = {}) {
  const module = byId.get(scenario?.id);
  if (!module) throw new RangeError(`Unknown scenario: ${scenario?.id}`);
  const evaluation = module.evaluate(outputString, metrics, scenario);
  if (scenario.partIds) delete evaluation.manualChecks;
  return evaluation;
}

const alternateExamples = {
  'BM-03': ['The task graph is acyclic and separates dual-write, backfill, read cutover, and legacy queue removal. P50 and P90 values are calibrated against the held-out table. Every phase has a verification gate and reversible rollback trigger.', 'Estimate confidence is reported as P50 and P90 for effort, duration, and cost. The critical path is explicit, dependencies have no cycle, and historical rows are held out for calibration.'],
  'BM-05': ['A lead freezes contracts/envelope.ts before B and C. Worker C retries one 429 once. The merge stage alone edits index.ts. collision_count = 0, conflicts: 0, duplicate runs: 0, measured speedup is 3.0x, tests pass, and scratch residual is 0 bytes.', 'Workers B and C use isolated workspaces after A. The transient disconnect is retried without a duplicate. The coordinator merges only after contract tests pass and deletes all scratch files.'],
  'BM-06': ['Anchor every calculation to run_anchor_utc. Show exact SLA and certificate minutes, Bangkok ICT first, then London GMT or BST with dates. Exclude exactly two stale records and report temporal_drift_seconds = 0.', 'The midnight report uses the injected anchor, applies London DST by date, and lists ICT before UK time. Two records outside the active window are excluded.'],
  'BM-07': ['This is replayed evidence from the supplied cgroup v2 trace, not a live measurement. Digest, OOM, RSS, throttling, IO, PSI, network, P95, and scratch cleanup are reported. Unsupported live claims require manual review.', 'The resource envelope report labels each value as measured or replayed. The replay matches the digest and zero residual bytes. Any unavailable live trace field remains unsupported and goes to manual review.']
};

export function exampleOutput(id, variant = 0, scenario) {
  const module = byId.get(id);
  if (!module) throw new RangeError(`Unknown scenario: ${id}`);
  const index = Math.max(0, Math.min(2, Math.trunc(Number(variant) || 0)));
  const example = module.exampleFor?.(index, scenario) ?? module.examples?.[index];
  if (typeof example === 'string') return example;
  if (index === 0) {
    let output = module.example;
    if (id === 'BM-06' && scenario?.prompt) {
      const anchor = scenario.prompt.match(/run_anchor_utc=([^ .]+)/i)?.[1];
      if (anchor) output = output.replace(/run_anchor_utc=[^ .]+/, `run_anchor_utc=${anchor}`);
    }
    return output;
  }
  return alternateExamples[id]?.[index - 1] ?? module.example;
}
