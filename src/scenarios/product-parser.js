const staticSvgElements = new Set([
  'svg', 'title', 'desc', 'g', 'defs', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline',
  'polygon', 'text', 'tspan', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'mask', 'pattern',
]);
const drawableSvgElements = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text']);
const activeSvgElements = /^(?:script|foreignObject|iframe|object|embed|use|image|a|animate|animateMotion|animateTransform|set|mpath|style)$/i;

export function fencedBlocks(output) {
  const blocks = [];
  let fence = null;
  for (const match of String(output ?? '').matchAll(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)(?:\r\n?|\n|$)/gm)) {
    const [line, delimiter, info] = match;
    if (!fence) {
      if (delimiter[0] === '`' && info.includes('`')) continue;
      fence = { delimiter, language: info.trim().toLowerCase(), start: match.index + line.length };
    } else if (delimiter[0] === fence.delimiter[0] && delimiter.length >= fence.delimiter.length && !info.trim()) {
      blocks.push({ language: fence.language, source: String(output ?? '').slice(fence.start, match.index) });
      fence = null;
    }
  }
  return blocks;
}

function attributes(source) {
  const result = new Map();
  let cursor = 0;
  while (cursor < source.length) {
    while (/\s/.test(source[cursor] ?? '')) cursor += 1;
    if (cursor >= source.length || source[cursor] === '/') break;
    const name = /^[A-Za-z_:][\w:.-]*/.exec(source.slice(cursor));
    if (!name) return null;
    cursor += name[0].length;
    while (/\s/.test(source[cursor] ?? '')) cursor += 1;
    if (source[cursor] !== '=') return null;
    cursor += 1;
    while (/\s/.test(source[cursor] ?? '')) cursor += 1;
    const quote = source[cursor];
    if (quote !== '"' && quote !== "'") return null;
    const end = source.indexOf(quote, cursor + 1);
    if (end < 0) return null;
    const key = name[0].toLowerCase();
    if (result.has(key)) return null;
    result.set(key, source.slice(cursor + 1, end));
    cursor = end + 1;
  }
  return result;
}

function completeHtml(source) {
  const document = source.replace(/^(?:\s*<!--[\s\S]*?-->)*\s*/, '').trim();
  return /^(?:<!doctype\s+html\s*>)?\s*<html(?=\s|>)(?:[^"'<>]|"[^"]*"|'[^']*')*>/i.test(document)
    && /<\/html\s*>\s*(?:<!--(?:(?!-->)[\s\S])*-->\s*)*$/i.test(document);
}

function htmlBodyIsUseful(source) {
  const body = /<body\b[^>]*>([\s\S]*?)<\/body\s*>/i.exec(source)?.[1] ?? '';
  const clean = body.replace(/<!--[\s\S]*?-->/g, '').replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '').replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, '');
  const visible = clean.replace(/<[^>]+>/g, '').trim();
  return /<(?:main|section|article|header|nav|button|a|canvas|div|h[1-6]|p|img)\b/i.test(clean) && visible.length > 0;
}

function scanProductScripts(source) {
  const records = [];
  const withoutScripts = [];
  let cursor = 0;
  while (cursor < source.length) {
    const nextComment = source.indexOf('<!--', cursor);
    const nextScript = /<script\b/i.exec(source.slice(cursor));
    const script = nextScript ? cursor + nextScript.index : -1;
    if (nextComment >= 0 && (script < 0 || nextComment < script)) {
      withoutScripts.push(source.slice(cursor, nextComment));
      const end = source.indexOf('-->', nextComment + 4);
      if (end < 0) break;
      cursor = end + 3;
      continue;
    }
    if (script < 0) {
      withoutScripts.push(source.slice(cursor));
      break;
    }
    withoutScripts.push(source.slice(cursor, script));
    let openEnd = script + 7;
    let quote = '';
    while (openEnd < source.length) {
      const char = source[openEnd];
      if (quote) {
        if (char === quote) quote = '';
      } else if (char === '"' || char === "'") {
        quote = char;
      } else if (char === '>') {
        break;
      }
      openEnd += 1;
    }
    if (openEnd < 0) break;
    const closeMatch = /<\/script\s*>/ig.exec(source.slice(openEnd + 1));
    if (!closeMatch) break;
    const close = openEnd + 1 + closeMatch.index;
    const attrs = attributes(source.slice(script + 7, openEnd));
    if (attrs?.get('type') === 'application/json' && attrs.get('id') === 'specmark-product') records.push(source.slice(openEnd + 1, close));
    cursor = close + closeMatch[0].length;
  }
  return { records, body: withoutScripts.join('') };
}

export function validPoster(source) {
  const svg = String(source ?? '').trim();
  const stack = [];
  let root = null;
  let drawable = false;
  for (const match of svg.matchAll(/<!--[\s\S]*?-->|<([^!?][^<>]*)>|<([!?][^<>]*)>/g)) {
    if (match[0].startsWith('<!--')) continue;
    if (match[2]) return false;
    const token = match[1].trim();
    if (token.startsWith('/')) {
      const name = token.slice(1).trim().toLowerCase();
      if (stack.pop() !== name) return false;
      continue;
    }
    const selfClosing = /\/\s*$/.test(token);
    const content = token.replace(/\/\s*$/, '').trim();
    const nameMatch = /^[A-Za-z][\w:.-]*/.exec(content);
    if (!nameMatch) return false;
    const name = nameMatch[0];
    if (!staticSvgElements.has(name) || activeSvgElements.test(name)) return false;
    const attrs = attributes(content.slice(name.length));
    if (!attrs) return false;
    for (const [key, value] of attrs) {
      if (/^(?:on[a-z]+|href|xlink:href|src|action|formaction|style|xmlns:)/i.test(key)) return false;
      if (/[\\&]|\/\*/.test(value) || /url\s*\(/i.test(value) && !/^url\(\s*#[\w.-]+\s*\)$/i.test(value)) return false;
    }
    if (!root) {
      if (name !== 'svg') return false;
      root = attrs;
      const box = root.get('viewbox')?.trim().split(/[\s,]+/).map(Number);
      if (root.get('xmlns') !== 'http://www.w3.org/2000/svg' || !box || box.length !== 4 || !box.every(Number.isFinite) || box[2] <= 0 || box[3] <= 0) return false;
    } else if (name === 'svg') return false;
    if (drawableSvgElements.has(name)) drawable = true;
    if (!selfClosing) stack.push(name.toLowerCase());
  }
  return Boolean(root && stack.length === 0 && drawable && /<\/svg\s*>\s*$/i.test(svg));
}

export function extractProductArtifacts(output) {
  const html = fencedBlocks(output).filter(block => block.language === 'html' && completeHtml(block.source));
  const svg = fencedBlocks(output).filter(block => block.language === 'svg' && validPoster(block.source));
  return { html: html.length === 1 ? html[0].source : null, svg: svg.length === 1 ? svg[0].source.trim() : null, htmlCount: html.length, svgCount: svg.length };
}

export function parseProductData(output) {
  const artifacts = extractProductArtifacts(output);
  if (!artifacts.html || !htmlBodyIsUseful(artifacts.html)) return { data: null, reason: 'Supply one complete fenced html document with useful offline body content.' };
  if (!artifacts.svg) return { data: null, reason: 'Supply one complete fenced svg poster with a finite positive viewBox and static vector content.' };
  const scanned = scanProductScripts(artifacts.html);
  if (scanned.records.length !== 1) return { data: null, reason: 'Provide exactly one product record with id="specmark-product" and type="application/json".' };
  try {
    const data = JSON.parse(scanned.records[0].trim());
    return data && typeof data === 'object' && !Array.isArray(data) ? { data, reason: '' } : { data: null, reason: 'The embedded application/json value must be an object.' };
  } catch {
    return { data: null, reason: 'The embedded application/json block is malformed.' };
  }
}
