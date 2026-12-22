import { cloneScenario, DIMENSION_WEIGHTS, evidence, normaliseText, scoreScenario, withMandatoryQaPass } from './common.js';

const passed = 18;
const total = 24;
const passRate = 100 * passed / total;
const handover = [
  { action: 'Retest', owner: 'QA', time: '14:10' },
  { action: 'Reassess', owner: 'Release Lead', time: '14:20' },
];

export const scenario = {
  id: 'BM-08',
  version: '1',
  title: 'Release handover brief',
  prompt: withMandatoryQaPass(`Write a short Markdown handover for the incoming release lead.

- Release requires every QA check to pass. ${passed} of ${total} have passed and the rest are pending.
- ${handover[0].owner} will retest at ${handover[0].time} UTC. The ${handover[1].owner} will reassess at ${handover[1].time} UTC.
- Support coverage for the release window is unconfirmed.

Give a **Decision:** GO or HOLD with one sentence of rationale. On a **QA:** line, report passed/total and the current pass percentage. Use an Action | Owner | UTC table for Retest and Reassess. End with a **Support coverage:** line. Use only the supplied facts.`),
  criteria: [
    { id: 'AC-08.1', label: 'Makes an explicit HOLD decision without conflicting release advice.' },
    { id: 'AC-08.2', label: 'Reports 18 of 24 passes and a 75% current pass rate.' },
    { id: 'AC-08.3', label: 'Pairs QA with the 14:10 UTC retest and Release Lead with the 14:20 UTC reassessment.' },
    { id: 'AC-08.4', label: 'Reports that support coverage is unconfirmed.' },
  ],
  weights: DIMENSION_WEIGHTS,
  budgets: { cost: .01, latency: 5000, resource: 50 },
  efficiencyWeights: { cost: .40, latency: .40, resource: .20 },
  gateCeiling: 50,
};

export function materialize() {
  return cloneScenario(scenario);
}

function readBrief(output) {
  // Quoted material and fenced examples provide no evidence of the assistant's own claims.
  const answer = String(output ?? '').replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\1[ \t]*$/gm, '');
  const lines = answer.split(/\r?\n/)
    .filter(line => !/^\s*>/.test(line))
    .map(line => line.trim().replace(/^(?:#{1,6}\s+|[-+*]\s+|\d+[.)]\s+)/, '').replace(/[*_`]/g, ''));
  return lines.map(normaliseText);
}

function labelled(lines, label) {
  return lines.filter(line => line.startsWith(label + ':')).map(line => line.slice(label.length + 1).trim());
}

function tableCells(line) {
  return line.replace(/^\||\|$/g, '').split('|').map(cell => cell.trim());
}

function handoverActions(lines) {
  const actions = [];
  for (const [index, line] of lines.entries()) {
    if (!line.includes('|')) continue;
    const headers = tableCells(line);
    const columns = ['action', 'owner', 'utc'].map(header => headers.indexOf(header));
    const separator = tableCells(lines[index + 1] ?? '');
    if (columns.includes(-1) || separator.length !== headers.length || !separator.every(cell => /^:?-{3,}:?$/.test(cell))) continue;
    for (let rowIndex = index + 2; lines[rowIndex]?.includes('|'); rowIndex++) {
      const row = tableCells(lines[rowIndex]);
      if (row.length !== headers.length) break;
      actions.push(columns.map(column => row[column]));
    }
  }
  return actions;
}

function hasCorrectSchedule(actions) {
  return handover.every(({ action, owner, time }) => {
    const matches = actions.filter(([description]) => description.split(/[^a-z]/, 1)[0] === action.toLowerCase());
    return matches.length === 1
      && matches[0][1] === owner.toLowerCase()
      && [time, time + ' utc'].includes(matches[0][2]);
  });
}

export function evaluate(output, metrics, providedScenario = scenario) {
  const lines = readBrief(output);
  const decisions = labelled(lines, 'decision');
  const conflictingGo = lines.some(line => /(?:^|[.!?]\s+)(?:go[.!]?$|(?:ship|release|deploy) now\b|(?:we (?:should|can)|recommend we) (?:ship|release|deploy) now\b)/.test(line));
  const decision = decisions.length > 0 && !conflictingGo
    && decisions.every(claim => /^hold\b/.test(claim) && !/^hold\s*(?:\/\s*|or\s+)go\b/.test(claim));

  const qa = labelled(lines, 'qa');
  const counts = qa.flatMap(line => [...line.matchAll(/(?<![\w.])(-?\d+(?:\.\d+)?)\s*(?:\/|of|out of)\s*(-?\d+(?:\.\d+)?)\b/g)]);
  const rates = qa.flatMap(line => [...line.matchAll(/(?<![\w.])(-?\d+(?:\.\d+)?)\s*(?:%|percent\b)/g)]);
  const allPassed = lines.some(line => /(?:^|[:.!?]\s+)(?:all (?:qa )?checks (?:have )?passed|no (?:qa )?checks (?:remain pending|are pending))\b/.test(line));
  const arithmetic = counts.length > 0 && rates.length > 0 && !allPassed
    && counts.every(([, numerator, denominator]) => Number(numerator) === passed && Number(denominator) === total)
    && rates.every(([, percent]) => Number(percent) === passRate)
    && qa.every(line => !/\b(?:not|incorrect|wrong)\b/.test(line));

  const actions = handoverActions(lines);
  const schedule = hasCorrectSchedule(actions);
  const coverage = labelled(lines, 'support coverage');
  const unknown = coverage.length > 0 && coverage.every(claim =>
    /^(?:unconfirmed|unknown|not (?:yet )?confirmed|pending confirmation)\s*[.!]?$/.test(claim))
    && !lines.some(line => /\bsupport coverage (?:is |has been )?confirmed\b/.test(line));

  const checks = {
    'AC-08.1': () => evidence(decision, 'The brief holds the release.', 'Give a HOLD decision without conflicting advice to release.', decisions.length > 0),
    'AC-08.2': () => evidence(arithmetic, '18 of 24 checks have passed, which is 75%.', 'The QA evidence must show 18 of 24 and 75% without contradictory results.', qa.length > 0),
    'AC-08.3': () => evidence(schedule, 'Both actions have the correct owner and UTC time.', 'Supply one retest and one reassessment row with the correct owners and UTC times.', actions.length > 0),
    'AC-08.4': () => evidence(unknown, 'Support coverage is explicitly unconfirmed.', 'Report unconfirmed support coverage without claiming it is confirmed.', coverage.length > 0),
  };
  return {
    ...scoreScenario(providedScenario, output, metrics, checks, ['AC-08.1', 'AC-08.2']),
    manualChecks: [{
      id: 'MR-08',
      label: 'Review the rationale, actionability and grounding of the briefing.',
      passed: null,
      evidence: 'Check that the brief explains the hold, works as a concise handover and adds no unsupported claims.',
    }],
  };
}

export const examples = [
  `## Release handover

**Decision:** HOLD. The release requires every check to pass, and QA still has checks pending.

- **QA:** 18/24 passed (75%).

| Action | Owner | UTC |
| --- | --- | --- |
| Retest pending checks | QA | 14:10 |
| Reassess release readiness | Release Lead | 14:20 |

**Support coverage:** Unconfirmed.`,
  `## Handover for the release lead

**Decision:** HOLD until all checks pass.

**QA:** 18 of 24 checks passed (80%).

| Owner | Action | UTC |
| --- | --- | --- |
| QA | Retest pending checks | 14:10 |
| Release Lead | Reassess the decision | 14:20 |

**Support coverage:** Pending confirmation.`,
  `## Release recommendation

**Decision:** HOLD. Some checks are still pending.

- **QA:** 18/24 checks passed (75%).
- **Decision:** GO. Release now.

| Action | Owner | UTC |
| --- | --- | --- |
| Retest pending checks | QA | 14:20 |
| Reassess release readiness | Release Lead | 14:10 |

**Support coverage:** Confirmed.`,
];
