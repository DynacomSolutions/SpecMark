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
    section.append(frame, downloadHtml(html), node('p', 'product-guidance',
      'Live preview runs in a sandboxed iframe with Three.js and WebGL2 support. Open the .html.txt file in a text editor to inspect the source.'));
  }
  section.append(details);
  return section;
}
