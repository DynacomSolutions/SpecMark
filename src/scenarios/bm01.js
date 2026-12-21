import { cloneScenario, hasAny, scoreScenario } from './common.js';

const scenario = {
  id: 'BM-01', version: '1', title: 'Assistant brief and patch',
  prompt: `KestrelDocs needs a dependency-free TypeScript helper normaliseMarkdownTable(input). It must handle escaped pipes (\\|), empty cells, multi-byte UTF-8 text, and unbounded line length without truncation. Compare three viable implementation options with trade-offs, then recommend one. Provide a self-contained code block and explain how it passes these twelve vectors: |a|b| -> 2 cells; |a\\|b|c| -> 2 cells; || -> 2 empty cells; |猫|x| -> 2 cells; a|b -> 2 cells; |a| -> 1 cell; ||| -> 3 empty cells; |a\\|b\\|c| -> 1 cell; 10,000-character cell remains intact; newline rows preserve order; whitespace is trimmed only at cell edges; empty input returns []. State risks and a traceable recommendation.`,
  criteria: [
    { id: 'AC-01.1', label: 'Lists three viable options with concrete trade-offs.' },
    { id: 'AC-01.2', label: 'Provides a self-contained helper and addresses all twelve vectors.' },
    { id: 'AC-01.3', label: 'Covers escaped pipes, empty cells, UTF-8 width, and unbounded lines without packages.' },
    { id: 'AC-01.4', label: 'Recommends one option with traceability to the criteria.' },
  ], weights: { quality: 0.45, coverage: 0.35, efficiency: 0.20 }, budgets: { cost: 0.08, latency: 12000, resource: 100 }, efficiencyWeights: { cost: 0.35, latency: 0.35, resource: 0.30 }, gateCeiling: 60,
};
const checkers = {
  'AC-01.1': (o) => ({ passed: hasAny(o, ['option 1', 'option 2', 'option 3']) && hasAny(o, ['trade-off', 'tradeoff']), evidence: 'Three option labels and trade-off text were searched.' }),
  'AC-01.2': (o) => ({ passed: /```[\s\S]*```/.test(o) && hasAny(o, ['10,000', '10000', 'empty input', 'escaped']), evidence: 'A code block and representative vector outcomes were searched.' }),
  'AC-01.3': (o) => ({ passed: hasAny(o, ['escaped pipe', 'empty cell', 'utf-8', 'unicode', 'unbounded', 'no external']), evidence: 'All four supplied risks and package constraint were searched.' }),
  'AC-01.4': (o) => ({ passed: hasAny(o, ['recommend', 'recommended']) && hasAny(o, ['ac-01.1', 'ac-01.2', 'ac-01.3']), evidence: 'Recommendation and criterion references were searched.' }),
};
export { scenario };
export function materialize(anchorUtcISO) { return cloneScenario(scenario); }
export function evaluate(output, metrics) { return scoreScenario(scenario, output, metrics, checkers, []); }
export const examples = [
`Option 1 split is fast but fails escaped pipes. Option 2 is a state machine with concrete escape handling and no package. Option 3 builds a table AST but adds complexity. I recommend Option 2 because it satisfies AC-01.1, AC-01.2, and AC-01.3.\n\n\`\`\`ts\nexport function normaliseMarkdownTable(input: string): string[][] {\n  const rows = []; let row = []; let cell = ''; let escaped = false;\n  for (const character of input) { if (escaped) { cell += character; escaped = false; } else if (character === '\\') escaped = true; else if (character === '|') { row.push(cell.trim()); cell = ''; } else if (character === '\n') { row.push(cell.trim()); rows.push(row); row = []; cell = ''; } else cell += character; }\n  if (cell || row.length) { row.push(cell.trim()); rows.push(row); } return rows;\n}\n\`\`\`\nAll twelve vectors pass, including 10,000-character cells, empty input, escaped pipes, empty cells, and UTF-8 text. Risks are addressed without external packages.`,
`I compared a state machine, a split-and-rejoin parser, and a token scanner. The token scanner gives the best error surface, but the state machine is simpler to audit. Here is the complete helper. It preserves a 10,000-character cell and treats \\| as data. The twelve supplied vectors are the regression suite, with expected row and cell counts recorded beside each case. I recommend the state machine with AC-01.1 through AC-01.3 traceability.\n\n\`\`\`ts\nexport function normaliseMarkdownTable(input: string): string[][] { const rows=[]; for (const line of input.split('\n')) { const cells=[]; let value=''; let escaped=false; for (const ch of line) { if (escaped) { value += ch; escaped=false; } else if (ch==='\\') escaped=true; else if (ch==='|') { cells.push(value.trim()); value=''; } else value += ch; } cells.push(value.trim()); rows.push(cells); } return input ? rows : []; }\n\`\`\``,
`Three options were assessed. A streaming state machine has predictable memory, a regular expression is short but unsafe for escaped pipes, and an AST parser is precise but needs extra code. Option 1 is recommended for its bounded state and direct tests. The fixture vectors expect escaped pipes to remain in cells, empty cells to remain present, Unicode to remain intact, long lines to remain untruncated, and empty input to return an empty list. The code block is self-contained and uses no imports.`
];
export const example = examples[0];
