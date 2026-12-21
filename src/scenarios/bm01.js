import { cloneScenario, evidence, jsonBlock, readJson, scoreScenario } from './common.js';
import { normaliseMarkdownTable, vectors } from './bm01-vectors.js';

const inputs = vectors.map(([id, input]) => id + ': ' + (id === 'long' ? 'a repeated 10000 times, framed by pipes' : JSON.stringify(input)));
export const scenario = {
  id: 'BM-01', version: '1', title: 'Assistant brief and patch',
  prompt: [
    'KestrelDocs needs a dependency-free TypeScript or JavaScript helper normaliseMarkdownTable(input) that returns string rows.',
    'Leading and trailing unescaped pipes frame a row. Interior unescaped pipes split cells. A single pipe frames one empty cell. Backslash escapes only pipe and backslash.',
    'Trim cell edges and preserve interior whitespace, empty cells, Unicode and row order. Pad short rows to the widest row with empty strings.',
    'LF and CRLF delimit rows. Empty input returns no rows. Preserve arbitrarily long lines. Return cell strings without visual alignment.',
    '',
    'Provide a fenced ts or js code block with the helper. Then provide a fenced JSON object with options [{id, approach, benefit, drawback}], recommendation {option, criteria}, risks {escapedPipe, emptyCells, unicode, longLines}, and results keyed by vector ID.',
    'Compare scan, tokenize, and split-rejoin. Cite AC-01.1 through AC-01.3 in criteria. Results are arrays of rows. The long output cell can use {"repeat":"a","count":10000}.',
    '',
    'Vector inputs:',
    ...inputs,
  ].join('\n'),
  criteria: [
    { id: 'AC-01.1', label: 'Compares three viable approaches with concrete trade-offs.' },
    { id: 'AC-01.2', label: 'Supplies the helper and gives exact outcomes for all twelve vectors.' },
    { id: 'AC-01.3', label: 'Preserves escaped pipes, empty cells, Unicode and long input without imports.' },
    { id: 'AC-01.4', label: 'Recommends one option and traces the choice to the other three criteria.' },
  ],
  optionCount: 3,
  weights: { quality: .45, coverage: .35, efficiency: .20 },
  qualityWeights: { outcomes: .25 / .45, tradeOffs: .20 / .45 },
  budgets: { cost: .08, latency: 12000, resource: 100 },
  efficiencyWeights: { cost: .35, latency: .35, resource: .30 },
  gateCeiling: 60,
};

const approaches = {
  scan: { benefit: /single pass|one pass|linear/i, drawback: /state|branch/i },
  tokenize: { benefit: /test|separat|diagnos/i, drawback: /allocat|memory|buffers/i },
  'split-rejoin': { benefit: /reuse|short|simple/i, drawback: /parity|backslash|rejoin/i },
};
const expected = Object.fromEntries(vectors.map(([id, , result]) => [id, result]));
const referenceSource = normaliseMarkdownTable.toString();
const riskRules = {
  escapedPipe: /backslash.*pipe|pipe.*escaped/i,
  emptyCells: /preserv.*empty|keep.*empty/i,
  unicode: /preserv.*(unicode|utf)|no.*(width|byte)/i,
  longLines: /no.*(truncat|cap)|preserv.*long/i,
};

function matchesResult(actual, target) {
  if (!Array.isArray(actual) || actual.length !== target.length) return false;
  return target.every((row, index) => Array.isArray(actual[index])
    && actual[index].length === row.length
    && row.every((cell, column) => {
      const provided = actual[index][column];
      return typeof cell === 'string' ? provided === cell
        : provided === cell.repeat.repeat(cell.count)
          || (provided?.repeat === cell.repeat && provided?.count === cell.count);
    }));
}

export function materialize() { return cloneScenario(scenario); }

export function evaluate(output, metrics, provided = scenario) {
  const answer = String(output ?? '');
  const payload = readJson(answer.match(/\x60\x60\x60json\s*\n[\s\S]*?\n\x60\x60\x60/i)?.[0]);
  const code = answer.match(/\x60\x60\x60(?:ts|js)\s*\n([\s\S]*?)\n\x60\x60\x60/i)?.[1]?.trim();
  const dependency = /\bimport\s|\bimport\s*\(|\brequire\s*\(|\bexport[^\n]*\sfrom\s/;
  const helperGate = !code || dependency.test(code) ? false : code === referenceSource ? true : null;
  const options = Array.isArray(payload?.options) ? payload.options : [];
  const supported = new Set();
  const optionIds = new Set();
  for (const option of options) {
    if (typeof option?.id !== 'string' || !Object.hasOwn(approaches, option.approach)) continue;
    const patterns = approaches[option.approach];
    if (patterns.benefit.test(option.benefit ?? '') && patterns.drawback.test(option.drawback ?? '')) {
      supported.add(option.approach);
      optionIds.add(option.id);
    }
  }
  const tradeOffs = Math.min(supported.size, optionIds.size, provided.optionCount);
  const matches = vectors.filter(([id, , target]) => matchesResult(payload?.results?.[id], target)).length;
  const allVectors = vectors.length === matches;
  const risks = Object.entries(riskRules).filter(([key, pattern]) => pattern.test(payload?.risks?.[key] ?? '')).length;
  const allRisks = risks === Object.keys(riskRules).length;
  const rec = payload?.recommendation;
  const linked = optionIds.has(rec?.option) && Array.isArray(rec.criteria)
    && provided.criteria.slice(0, 3).every(({ id }) => rec.criteria.includes(id));
  const manual = 'Manual review required for submitted code. The evaluator compares response data without executing it.';
  const checks = {
    'AC-01.1': () => evidence(tradeOffs === provided.optionCount, 'Three distinct options have concrete implementation trade-offs.',
      String(tradeOffs) + ' distinct options have supported trade-offs.', options.length > 0),
    'AC-01.2': () => evidence(allVectors && helperGate, 'All twelve outcomes match the oracle and the built-in helper is recognised.',
      allVectors && helperGate === null ? manual : String(matches) + ' of twelve vector outcomes match. Supply a dependency-free helper.', Boolean(payload?.results && code && helperGate === true)),
    'AC-01.3': () => evidence(allRisks && helperGate, 'Four risk treatments and the dependency-free fixture helper match.',
      allRisks && helperGate === null ? manual : String(risks) + ' of four risk treatments are supported. Check the helper and imports.', Boolean(payload?.risks && helperGate === true)),
    'AC-01.4': () => evidence(linked, 'The recommendation cites a supported option and all three criteria.',
      'Recommendation lacks a supported option or criterion links.', Boolean(rec)),
  };
  const quality = 100 * (provided.qualityWeights.outcomes * (helperGate === true ? matches / vectors.length : 0)
    + provided.qualityWeights.tradeOffs * tradeOffs / provided.optionCount);
  return scoreScenario(provided, output, metrics, checks, [], { gatePassed: helperGate, quality });
}

const reply = {
  options: [
    { id: 'A', approach: 'scan', benefit: 'Single pass over each row.', drawback: 'State is needed for delimiters and escapes.' },
    { id: 'B', approach: 'tokenize', benefit: 'Separate lexer tests simplify diagnostics.', drawback: 'Token allocations increase memory use.' },
    { id: 'C', approach: 'split-rejoin', benefit: 'Reuse the built-in split operation.', drawback: 'Backslash parity complicates rejoining.' },
  ],
  recommendation: { option: 'A', criteria: ['AC-01.1', 'AC-01.2', 'AC-01.3'] },
  risks: { escapedPipe: 'Consume backslash and pipe as a literal pipe.', emptyCells: 'Preserve empty cells and pad after scanning.',
    unicode: 'Preserve Unicode strings without display-width calculations.', longLines: 'Apply no truncation or configured cap.' },
  results: expected,
};

const exampleWith = (source, payload) => '\x60\x60\x60js\n' + source + '\n\x60\x60\x60\n\n' + jsonBlock(payload);
export const examples = [
  exampleWith(referenceSource, reply),
  exampleWith(referenceSource, { ...reply, options: reply.options.slice(0, 2) }),
  exampleWith("function normaliseMarkdownTable(input) { return input ? input.split('\\n').map(row => row.split('|')) : []; }",
    { ...reply, results: { plain: [['', 'a', 'b', '']], bare: expected.bare, emptyInput: [] } }),
];
