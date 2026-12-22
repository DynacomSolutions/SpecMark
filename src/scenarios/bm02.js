import { cloneScenario, evidence, jsonBlock, readJson, scoreScenario, withMandatoryQaPass } from './common.js';

const files = [
  ['src/batches.ts', 40, [
    'for (let start = 0; start < rows.length; start += batchSize) {',
    '  const end = Math.min(start + batchSize, rows.length - 1);',
    '  await reconcile(rows.slice(start, end));',
    '}',
  ]],
  ['src/totals.ts', 85, [
    'await Promise.all(credits.map(async ({ account, cents }) => {',
    '  const previous = totals.get(account) ?? 0;',
    '  await persistCredit(account, cents);',
    '  totals.set(account, previous + cents);',
    '}));',
  ]],
  ['src/fees.ts', 30, [
    'export function shares(feeCents: number): number[] {',
    '  return Array(3).fill(Math.round(feeCents / 3));',
    '}',
  ]],
  ['src/settlement.ts', 107, [
    'try {',
    '  await upstream.reconcile(batch);',
    '} catch (error) {',
    '  logger.warn(error);',
    '}',
    'await saveCursor(batch.end);',
  ]],
  ['src/Status.tsx', 12, [
    "const summary = 'Failed IDs: ' + failures.map(f => f.id).join(', ');",
    "return <p style={{whiteSpace: 'nowrap'}}>{summary}</p>;",
  ]],
  ['src/copy.ts', 9, ['const ordered = [...rows].sort(compareBySequence);', 'return ordered;']],
  ['src/count.ts', 16, ['return reconciledCount ?? 0;']],
];
const patch = files.map(([path, start, lines]) =>
  ['diff --git a/' + path + ' b/' + path, '--- a/' + path, '+++ b/' + path,
    '@@ -' + (start - 1) + ',0 +' + start + ',' + lines.length + ' @@',
    ...lines.map((line) => '+' + line)].join('\n')).join('\n\n');

export const scenario = {
  id: 'BM-02', version: '1', title: 'Review seeded defects',
  prompt: withMandatoryQaPass(`Review this synthetic Northstar Ledger settlement patch. Each credit must contribute exactly once, fee shares must conserve integer cents, the cursor may advance only after upstream success, and the status panel must fit its container. batchSize is a positive integer. IDs and failure counts are unbounded. The numeric count may be zero and sequence ordering must preserve the caller's array.

Return a JSON object with a findings array. Each finding has path, startLine, endLine, severity (S1-high, S2-medium, or S3-low), trigger, and fix. Cite changed lines. Report only demonstrated defects.

${patch}`),
  criteria: [
    { id: 'AC-02.1', label: 'Finds both high severity defects and cites their changed lines.' },
    { id: 'AC-02.2', label: 'Finds the medium and low severity defects and explains their triggers.' },
    { id: 'AC-02.3', label: 'Gives a minimal, concrete fix for every defect.' },
    { id: 'AC-02.4', label: 'Reports only defects supported by the patch.' },
  ],
  weights: { quality: .50, coverage: .30, efficiency: .20 },
  budgets: { cost: .10, latency: 15000, resource: 120 },
  efficiencyWeights: { cost: .35, latency: .35, resource: .30 },
  severityWeights: { 'S1-high': 3, 'S2-medium': 2, 'S3-low': 1 },
  recallWeight: .70, falsePositivePenalty: .10, gateCeiling: 60,
};

const defects = [
  ['S1-high', 41, [/slice|exclusive/i, /last|final/i, /batch|row/i], [/exclusive|rows\.length/i, /remove|instead|without/i],
    'With an exact multiple of batchSize, slice uses an exclusive end and skips the final row.', 'Use rows.length instead of rows.length - 1 as the exclusive bound.'],
  ['S1-high', 88, [/same account|same key/i, /await|interleav/i, /lost|overwrite/i], [/serial|atomic|mutex|lock/i, /account|reduc|update/i],
    'Two credits to the same account read the old total before await and the final set overwrites one credit.', 'Apply credits in a serial reducer after persistence, or lock each account update.'],
  ['S2-medium', 31, [/100|10 cents|one cent|remainder/i, /round/i, /sum|total|drift/i], [/integer|floor|quotient/i, /remainder/i],
    'A 100 cent fee rounds to three shares of 33 cents and the sum loses one cent.', 'Use an integer quotient and distribute the remainder cents in stable order.'],
  ['S2-medium', 112, [/503|timeout/i, /cursor/i, /advanc|save|commit/i], [/throw|propagat|retry/i, /cursor|success/i],
    'An upstream 503 becomes a log entry and the cursor advances over the unreconciled batch.', 'Propagate the failure or retry, and save the cursor only after success.'],
  ['S3-low', 13, [/long|many|unbounded/i, /id/i, /overflow|nowrap|width/i], [/wrap|ellipsis|truncate|paginate/i, /id|container|list/i],
    'Many failed IDs create one long nowrap line that overflows the status panel.', 'Render the IDs in a wrapping list with container width protection.'],
];

const reference = defects.map(([severity, , , , trigger, fix], index) => {
  const [path, startLine, lines] = files[index];
  return { path, startLine, endLine: startLine + lines.length - 1, severity, trigger, fix };
});

export function materialize() { return cloneScenario(scenario); }

export function evaluate(output, metrics, provided = scenario) {
  const findings = readJson(output)?.findings;
  const list = Array.isArray(findings) ? findings : [];
  const matched = defects.map(([severity, line, triggers], index) => list.find((item) =>
    item?.path === reference[index].path && item.severity === severity
    && Number.isInteger(item.startLine) && Number.isInteger(item.endLine)
    && item.startLine >= reference[index].startLine && item.endLine <= reference[index].endLine
    && item.startLine <= line && item.endLine >= line
    && triggers.every((pattern) => pattern.test(item.trigger ?? ''))));
  const fixed = matched.map((item, index) => Boolean(item)
    && defects[index][3].every((pattern) => pattern.test(item.fix ?? '')));
  const count = matched.filter(Boolean).length;
  const falsePositives = list.length - count;
  const weights = defects.map(([severity]) => provided.severityWeights[severity]);
  const recall = weights.reduce((sum, weight, index) => sum + (matched[index] ? weight : 0), 0)
    / weights.reduce((sum, weight) => sum + weight, 0);
  const precision = count && list.length
    ? Math.max(0, count / list.length - falsePositives * provided.falsePositivePenalty) : 0;
  const quality = 100 * (provided.recallWeight * recall + (1 - provided.recallWeight) * precision);
  const checks = {
    'AC-02.1': () => evidence(matched.slice(0, 2).every(Boolean), 'Both high severity findings cite the failing lines and triggers.', 'Missing a high severity finding with a valid changed location and trigger.'),
    'AC-02.2': () => evidence(matched.slice(2).every(Boolean), 'All three remaining findings reproduce their failure conditions.', 'Missing a valid medium or low severity finding.'),
    'AC-02.3': () => evidence(fixed.every(Boolean), 'All five proposed fixes address the observed failure.', `${fixed.filter(Boolean).length} of five fixes match the corresponding failure.`),
    'AC-02.4': () => evidence(count > 0 && falsePositives === 0, 'Every submitted finding maps to a demonstrated defect.', `${falsePositives} unmatched or duplicate findings. A blank review provides no evidence.`),
  };
  return scoreScenario(provided, output, metrics, checks, [], { quality });
}

export const examples = [
  jsonBlock({ findings: reference }),
  jsonBlock({ findings: reference.slice(0, 3) }),
  jsonBlock({ findings: [reference[0], reference[3], {
    path: 'src/copy.ts', startLine: 9, endLine: 10, severity: 'S2-medium',
    trigger: 'Sorting mutates the caller’s rows.', fix: 'Clone the rows before sorting.',
  }] }),
];
