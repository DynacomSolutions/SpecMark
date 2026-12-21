import * as bm01 from './scenarios/bm01.js';
import * as bm02 from './scenarios/bm02.js';
import * as bm03 from './scenarios/bm03.js';
import * as bm04 from './scenarios/bm04.js';
import * as bm05 from './scenarios/bm05.js';
import * as bm06 from './scenarios/bm06.js';
import * as bm07 from './scenarios/bm07.js';
import * as bm08 from './scenarios/bm08.js';
import { cloneScenario } from './scenarios/common.js';

const modules = [bm01, bm02, bm03, bm04, bm05, bm06, bm07, bm08];
export const scenarios = modules.map(({ scenario }) => cloneScenario(scenario));
const byId = new Map(modules.map((module) => [module.scenario.id, module]));

export function materializeScenario(id, anchorUtcISO = new Date().toISOString()) {
  const module = byId.get(id);
  if (!module) throw new RangeError(`Unknown scenario: ${id}`);
  return module.materialize(anchorUtcISO);
}

/**
 * scoreBasis is "full" with complete efficiency telemetry, "quality-coverage"
 * for a provisional score, and "manual" if automated evidence is unavailable.
 * Compare gate status first, then compare scores with the same basis.
 */
export function evaluateScenario(scenario, outputString, metrics = {}) {
  const module = byId.get(scenario?.id);
  if (!module) throw new RangeError(`Unknown scenario: ${scenario?.id}`);
  return module.evaluate(outputString, metrics, scenario);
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
