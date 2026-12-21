export function normaliseMarkdownTable(input) {
  if (input === '') return [];
  let width = 0;
  const rows = input.split(/\r?\n/).map((line) => {
    const cells = [];
    let cell = '';
    let trailingDelimiter = false;
    for (let index = 0; index < line.length; index++) {
      const character = line[index];
      trailingDelimiter = false;
      if (character === '\\' && ['\\', '|'].includes(line[index + 1])) {
        cell += line[++index];
      } else if (character === '|') {
        if (index > 0) cells.push(cell.trim());
        cell = '';
        trailingDelimiter = true;
      } else {
        cell += character;
      }
    }
    if (!trailingDelimiter || !cells.length) cells.push(cell.trim());
    width = Math.max(width, cells.length);
    return cells;
  });
  for (const row of rows) {
    while (row.length < width) row.push('');
  }
  return rows;
}

export const vectors = [
  ['plain', '|a|b|', [['a', 'b']]],
  ['escaped', '|a\\|b|c|', [['a|b', 'c']]],
  ['emptyCell', '|a||b|', [['a', '', 'b']]],
  ['unicode', '|猫|café|', [['猫', 'café']]],
  ['bare', 'a|b', [['a', 'b']]],
  ['oneCell', '|a|', [['a']]],
  ['padding', '|a|b|\n|c|', [['a', 'b'], ['c', '']]],
  ['twoEscapes', '|a\\|b\\|c|', [['a|b|c']]],
  ['long', '|' + 'a'.repeat(10000) + '|', [[{ repeat: 'a', count: 10000 }]]],
  ['lineBreak', 'a|b\r\nc|d', [['a', 'b'], ['c', 'd']]],
  ['trim', '| a b | c |', [['a b', 'c']]],
  ['emptyInput', '', []],
];
