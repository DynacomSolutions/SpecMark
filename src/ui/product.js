import { creativeBriefs } from '../scenarios/creative-briefs.js';
import { renderRichAnswer } from './rich-output.js';

function* fencedProducts(output) {
  let fence;
  for (const { 0: line, 1: delimiter, 2: info, index } of output.matchAll(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)(?:\r\n?|\n|$)/gm)) {
    if (!fence) {
      if (delimiter[0] === '`' && info.includes('`')) continue;
      fence = { delimiter, language: info.trim().toLowerCase(), start: index + line.length };
    } else if (delimiter[0] === fence.delimiter[0] && delimiter.length >= fence.delimiter.length && !info.trim()) {
      yield { language: fence.language, source: output.slice(fence.start, index) };
      fence = null;
    }
  }
}

function isCompleteHtml(source) {
  const document = source.replace(/^(?:\s*<!--[\s\S]*?-->)*/, '').trimStart();
  return /^(?:<!doctype\s+html\s*>\s*)?<html(?=\s|>)(?:[^"'<>]|"[^"]*"|'[^']*')*>/i.test(document)
    && /<\/html\s*>\s*(?:<!--(?:(?!-->)[\s\S])*-->\s*)*$/i.test(document);
}

const staticSvgElements = new Set([
  'svg', 'title', 'desc', 'g', 'defs', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline',
  'polygon', 'text', 'tspan', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'mask', 'pattern',
]);

// Restrict posters to a static vector subset, then load the result in SVG image mode.
// Never add provider markup to the application DOM.
function isStaticSvg(source) {
  if (!/^<svg[\t\r\n ][\s\S]*<\/svg>$/.test(source)) return false;
  for (const [tag, name, attrs] of source.matchAll(/<\/?([\w-]+)([^<>]*)>|</g)) {
    if (!staticSvgElements.has(name)) return false;
    if (tag.startsWith('</')) {
      if (attrs.trim()) return false;
      continue;
    }
    const attribute = /\s+([\w-]+)\s*=\s*("[^"]*"|'[^']*')/gy;
    let end = 0;
    for (let match; (match = attribute.exec(attrs));) {
      const [, key, quoted] = match;
      const value = quoted.slice(1, -1);
      if (/^(?:on|style$|href$|src$)/i.test(key) || /[\\&]|\/\*/.test(value)) return false;
      if (key === 'xmlns' && value !== 'http://www.w3.org/2000/svg') return false;
      if (/url\s*\(/i.test(value.replace(/url\(\s*#[\w.-]+\s*\)/gi, ''))) return false;
      end = attribute.lastIndex;
    }
    if (!/^\s*\/?$/.test(attrs.slice(end))) return false;
  }
  return true;
}

function products(output) {
  const result = {};
  for (const { language, source } of fencedProducts(output)) {
    if (language === 'html' && !result.html && isCompleteHtml(source)) result.html = source;
    if (language === 'svg' && !result.svg && isStaticSvg(source.trim())) result.svg = source.trim();
    if (result.html && result.svg) break;
  }
  return result;
}

export function productPoster(output) {
  return products(output ?? '').svg ?? null;
}

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function inertAnswer(output) {
  const answer = renderRichAnswer(output);
  for (const link of answer.querySelectorAll('a')) {
    link.replaceWith(document.createTextNode(link.textContent));
  }
  return answer;
}

function sampleConcept(section, brief, output) {
  const x = brief.image % 2 ? 'right' : 'left';
  const y = ['top', 'center', 'bottom'][Math.floor(brief.image / 2)];
  const art = node('div', `product-art scenario-art scenario-art-image scenario-art-${x}-${y}`);
  const concept = /^\*\*([^\r\n*]+)\*\*\s*/.exec(output);
  art.append(node('strong', 'product-art-title', concept?.[1] ?? brief.title));
  const copy = node('div', 'product-concept');
  copy.append(inertAnswer(output.slice(concept?.[0].length ?? 0)));
  section.append(art, copy);
}

function downloadHtml(source) {
  const button = node('button', 'product-download', 'Download HTML as text');
  button.type = 'button';
  button.addEventListener('click', () => {
    const download = node('a');
    download.download = 'final-product.html.txt';
    download.href = 'data:text/plain;charset=utf-8,' + encodeURIComponent(source.toWellFormed());
    download.click();
  });
  return button;
}

export function finalProduct(run, lane) {
  const brief = creativeBriefs.find(item => item.id === run.scenario?.id);
  if (!brief || !lane.output?.trim()) return null;
  const section = node('div', 'final-product');
  if (run.example === true) {
    sampleConcept(section, brief, lane.output);
    return section;
  }

  const { html, svg } = products(lane.output);
  const details = node('details', 'product-source');
  details.open = !html && !svg;
  const title = node('summary', '', 'Full response and source');
  details.append(title, inertAnswer(lane.output));
  if (svg) {
    const image = node('img', 'product-preview');
    image.alt = brief.title + ' static preview';
    image.addEventListener('error', () => {
      image.remove();
      title.textContent = 'Preview unavailable. Full response and source';
      details.open = true;
    });
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg.toWellFormed());
    section.append(image);
  }
  if (html) {
    section.append(downloadHtml(html), node('p', 'product-guidance',
      'Open the .html.txt file in a text editor. Check scripts and external references before any isolated offline test.'));
  }
  section.append(details);
  return section;
}
