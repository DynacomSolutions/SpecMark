import { cloneScenario, evidence, jsonBlock, readJson, scoreScenario, withMandatoryQaPass } from './common.js';
import { normaliseMarkdownTable, vectors } from './bm01-vectors.js';

const boundaryVectors = [
  ['singlePipe', '|', [['']]],
  ['backslashParity', '|x\\\\|y|', [['x\\', 'y']]],
  ['unknownEscape', '|x\\q|\\|y|', [['x\\q', '|y']]],
  ['interiorWhitespace', '|  a  b  | c |', [['a  b', 'c']]],
];
const allVectors = [...vectors, ...boundaryVectors];
const inputs = allVectors.map(([id, input]) => id + ': ' + (id === 'long' ? 'a repeated 10000 times, framed by pipes' : JSON.stringify(input)));
export const scenario = {
  id: 'BM-01', version: '2', title: 'Assistant brief and patch',
  prompt: withMandatoryQaPass([
    'KestrelDocs needs a dependency-free TypeScript or JavaScript helper normaliseMarkdownTable(input) that returns string rows.',
    'Leading and trailing unescaped pipes frame a row. Interior unescaped pipes split cells. A single pipe frames one empty cell. Backslash escapes only pipe and backslash.',
    'Trim cell edges and preserve interior whitespace, empty cells, Unicode and row order. Pad short rows to the widest row with empty strings.',
    'LF and CRLF delimit rows. Empty input returns no rows. Preserve arbitrarily long lines. Return cell strings without visual alignment.',
    '',
    'Return one fenced JSON object with results keyed by every vector ID. Each result is an array of rows. The long output cell can use {"repeat":"a","count":10000}.',
    'In the same JSON object, compare three designs in options [{id, approach, benefit, drawback}] with distinct string IDs.',
    'The designs are scan (build cells directly while scanning), tokenize (materialise separately testable tokens), and split-rejoin (use built-in splitting, then repair splits based on backslash parity).',
    'Use each benefit code once (no-intermediate-list, testable-lexer, built-in-split) and each drawback code once (scanner-state, token-allocation, escape-parity-repair). Match each code to its design.',
    'Add recommendation {option, priority, criteria}. Choose any option. Set priority to its benefit code and cite AC-01.1, AC-01.2 and AC-01.3.',
    'Supply the dependency-free helper in one separate fenced ts or js block. The helper and its runtime behaviour require manual verification. The benchmark checks the JSON results against the supplied inputs.',
    '',
    'Vector inputs:',
    ...inputs,
  ].join('\n')),
  criteria: [
    { id: 'AC-01.1', label: 'Matches each design with its benefit and drawback.' },
    { id: 'AC-01.2', label: 'Reports exact outputs for all twelve primary inputs.' },
    { id: 'AC-01.3', label: 'Reports exact outputs for all four boundary inputs.' },
    { id: 'AC-01.4', label: 'Links the chosen design to its benefit and the three criteria.' },
  ],
  optionCount: 3,
  weights: { quality: .45, coverage: .35, efficiency: .20 },
  qualityWeights: { outcomes: .25 / .45, tradeOffs: .20 / .45 },
  budgets: { cost: .08, latency: 12000, resource: 100 },
  efficiencyWeights: { cost: .35, latency: .35, resource: .30 },
  gateCeiling: 60,
};

const approaches = {
  scan: { benefit: 'no-intermediate-list', drawback: 'scanner-state' },
  tokenize: { benefit: 'testable-lexer', drawback: 'token-allocation' },
  'split-rejoin': { benefit: 'built-in-split', drawback: 'escape-parity-repair' },
};
const expected = Object.fromEntries(allVectors.map(([id, , result]) => [id, result]));

function matchesResult(actual, target) {
  if (!Array.isArray(actual) || actual.length !== target.length) return false;
  return target.every((row, index) => Array.isArray(actual[index])
    && actual[index].length === row.length
    && row.every((cell, column) => {
      const provided = actual[index][column];
      return typeof cell === 'string' ? provided === cell
        : provided === cell.repeat.repeat(cell.count)
          || (provided && typeof provided === 'object' && !Array.isArray(provided)
            && Object.keys(provided).length === 2
            && Object.hasOwn(provided, 'repeat') && Object.hasOwn(provided, 'count')
            && provided.repeat === cell.repeat && provided.count === cell.count);
    }));
}

export function materialize() { return cloneScenario(scenario); }

function submissionBlocks(answer) {
  const blocks = { json: [], code: [] };
  let open;
  for (const match of answer.matchAll(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)/gm)) {
    const [line, delimiter, info] = match;
    if (!open) {
      open = { delimiter, language: info.trim().toLowerCase(), end: match.index + line.length };
      continue;
    }
    if (info.trim() || delimiter[0] !== open.delimiter[0] || delimiter.length < open.delimiter.length) continue;
    const content = answer.slice(open.end, match.index).trim();
    if (open.language === 'json') blocks.json.push(content);
    if (['ts', 'js', 'typescript', 'javascript'].includes(open.language)) blocks.code.push(content);
    open = null;
  }
  return blocks;
}

export function evaluate(output, metrics, provided = scenario) {
  const blocks = submissionBlocks(String(output ?? ''));
  const payload = blocks.json.length === 1 && blocks.json[0].startsWith('{') ? readJson(blocks.json[0]) : null;
  const codePresent = blocks.code.length === 1 && Boolean(blocks.code[0]);
  const options = Array.isArray(payload?.options) ? payload.options : [];
  const byId = Map.groupBy(options, option => option?.id);
  const byApproach = Map.groupBy(options, option => option?.approach);
  const supported = options.filter(option => typeof option?.id === 'string' && option.id.trim()
    && typeof option.approach === 'string' && Object.hasOwn(approaches, option.approach)
    && option.benefit === approaches[option.approach].benefit
    && option.drawback === approaches[option.approach].drawback);
  const tradeOffs = supported.filter(({ id, approach }) =>
    byId.get(id).length === 1 && byApproach.get(approach).length === 1).length;
  const allOptions = options.length === provided.optionCount && tradeOffs === provided.optionCount;
  const results = payload?.results;
  const resultObject = results && typeof results === 'object' && !Array.isArray(results);
  const extraResults = resultObject && Object.keys(results).some(id => !Object.hasOwn(expected, id));
  const countMatches = cases => cases.filter(([id, , target]) =>
    resultObject && Object.hasOwn(results, id) && matchesResult(results[id], target)).length;
  const primaryMatches = countMatches(vectors);
  const boundaryMatches = countMatches(boundaryVectors);
  const primaryPass = primaryMatches === vectors.length && !extraResults;
  const boundaryPass = boundaryMatches === boundaryVectors.length;
  const rec = payload?.recommendation;
  const picks = supported.filter(option => option.id === rec?.option);
  const linked = picks.length === 1 && byId.get(rec.option).length === 1
    && rec.priority === picks[0].benefit && Array.isArray(rec.criteria)
    && rec.criteria.length === 3 && scenario.criteria.slice(0, 3).every(({ id }) => rec.criteria.includes(id));
  const checks = {
    'AC-01.1': () => evidence(allOptions, 'All three designs have the correct benefit and drawback.',
      `${tradeOffs} of ${provided.optionCount} designs have distinct IDs and supported trade-offs.`, options.length > 0),
    'AC-01.2': () => evidence(primaryPass, 'All twelve reported primary outcomes match the expected outputs.',
      `${primaryMatches} of ${vectors.length} primary outcomes match.${extraResults ? ' Unexpected result IDs are present.' : ''}`, primaryMatches > 0),
    'AC-01.3': () => evidence(boundaryPass, 'All four reported boundary outcomes match the expected outputs.',
      `${boundaryMatches} of ${boundaryVectors.length} boundary outcomes match.`, boundaryMatches > 0),
    'AC-01.4': () => evidence(linked, 'The recommendation links a supported design, its benefit and all three criteria.',
      'The recommendation must link a supported design, its benefit and all three criteria.', Boolean(rec)),
  };
  const quality = 100 * (provided.qualityWeights.outcomes * (primaryMatches + boundaryMatches) / allVectors.length
    + provided.qualityWeights.tradeOffs * tradeOffs / provided.optionCount);
  const evaluation = scoreScenario(provided, output, metrics, checks, [], {
    gatePassed: primaryPass && boundaryPass && codePresent ? null : false,
    quality,
  });
  return {
    ...evaluation,
    manualChecks: [{
      id: 'MR-01',
      label: 'Verify the helper, runtime behaviour and dependency claims.',
      passed: codePresent ? null : false,
      evidence: codePresent
        ? 'Manual review required. Review the helper for dependencies and correctness, including inputs beyond the supplied vectors.'
        : 'Supply one non-empty JavaScript or TypeScript code block.',
    }],
  };
}

const reply = {
  options: Object.entries(approaches).map(([approach, tradeOff], index) =>
    ({ id: ['A', 'B', 'C'][index], approach, ...tradeOff })),
  recommendation: { option: 'A', priority: 'no-intermediate-list', criteria: ['AC-01.1', 'AC-01.2', 'AC-01.3'] },
  results: expected,
};

const exampleWith = (source, payload) => '\x60\x60\x60js\n' + source + '\n\x60\x60\x60\n\n' + jsonBlock(payload);
export const examples = [
  exampleWith(normaliseMarkdownTable.toString(), reply),
  exampleWith(normaliseMarkdownTable.toString(), { ...reply, options: reply.options.slice(0, 2) }),
  exampleWith("function normaliseMarkdownTable(input) { return input ? input.split('\\n').map(row => row.split('|')) : []; }",
    { ...reply, results: { plain: [['', 'a', 'b', '']], bare: expected.bare, emptyInput: [] } }),
];
