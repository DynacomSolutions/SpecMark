import { creativeBriefs } from '../scenarios/creative-briefs.js';
import { extractProductArtifacts } from '../scenarios/product-parser.js';
import { renderRichAnswer } from './rich-output.js';

export function productPoster(output) {
  return extractProductArtifacts(output).svg;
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

export function downloadArtifact(source, filename, mimeType) {
  const button = node('button', 'product-download', 'Download');
  button.type = 'button';
  button.addEventListener('click', () => {
    const download = node('a');
    download.download = filename;
    download.href = 'data:' + mimeType + ',' + encodeURIComponent(source.toWellFormed());
    download.click();
  });
  return button;
}

export function openInNewTab(run, lane, source, mimeType) {
  const link = node('a', 'product-open-tab', 'Open in new tab');
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  if (run?.id && lane?.modelId) {
    link.href = '/runs/' + encodeURIComponent(run.id) + '/artifacts/' + encodeURIComponent(lane.modelId);
  } else {
    link.href = '#';
    link.addEventListener('click', event => {
      event?.preventDefault?.();
      const blob = new Blob([source.toWellFormed()], { type: mimeType });
      const url = URL.createObjectURL(blob);
      const opened = globalThis.open?.(url, '_blank', 'noopener,noreferrer');
      if (!opened) {
        const temp = node('a');
        temp.target = '_blank';
        temp.rel = 'noopener noreferrer';
        temp.href = url;
        temp.click();
      }
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    });
  }
  return link;
}

export function productArtifactSpec(run, lane) {
  const brief = creativeBriefs.find(item => item.id === run?.scenario?.id);
  if (!brief || !lane?.output?.trim()) return null;
  if (run?.example === true) {
    return { brief, example: true, html: null, svg: null, source: null, filename: null, mimeType: null };
  }
  const { html, svg } = extractProductArtifacts(lane.output);
  const source = html ?? svg ?? null;
  const filename = html ? 'final-product.html' : (svg ? 'final-product.svg' : null);
  const mimeType = html ? 'text/html;charset=utf-8' : (svg ? 'image/svg+xml;charset=utf-8' : null);
  return { brief, example: false, html, svg, source, filename, mimeType };
}

function productActions(run, lane, { html, svg }) {
  const source = html ?? svg;
  const filename = html ? 'final-product.html' : 'final-product.svg';
  const mimeType = html ? 'text/html;charset=utf-8' : 'image/svg+xml;charset=utf-8';
  const actions = node('div', 'product-actions');
  actions.append(openInNewTab(run, lane, source, mimeType), downloadArtifact(source, filename, mimeType));
  return actions;
}

export function finalProduct(run, lane) {
  const brief = creativeBriefs.find(item => item.id === run.scenario?.id);
  if (!brief || !lane.output?.trim()) return null;
  const section = node('div', 'final-product');
  if (run.example === true) {
    sampleConcept(section, brief, lane.output);
    return section;
  }

  const { html, svg } = extractProductArtifacts(lane.output);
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
    const frame = node('iframe', 'product-frame');
    frame.title = brief.title + ' interactive preview';
    frame.setAttribute('sandbox', 'allow-scripts allow-downloads');
    frame.setAttribute('loading', 'lazy');
    frame.srcdoc = html.toWellFormed();
    section.append(frame, productActions(run, lane, { html, svg }), node('p', 'product-guidance',
      'Live preview runs in a sandboxed iframe with Three.js and WebGL2 support. Use Open in new tab for a full-screen sandboxed view, or Download to save the file locally.'));
  } else if (svg) {
    section.append(productActions(run, lane, { html, svg }));
  }
  section.append(details);
  return section;
}
