import { creativeBriefs } from '../scenarios/creative-briefs.js';
import { extractProductArtifacts } from '../scenarios/product-parser.js';
import { renderRichAnswer } from './rich-output.js';
import { t } from './i18n.js';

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
  const button = node('button', 'product-download', t('product.download'));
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
  const link = node('a', 'product-open-tab', t('product.openInNewTab'));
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

export const ARTEFACT_ERROR_MESSAGE_TYPE = 'specmark-artefact-error';

function safeInlineJson(value) {
  return JSON.stringify(String(value ?? '')).replace(/</g, '\\u003c');
}

export function injectPreviewErrorShim(html, { runId = '', modelId = '' } = {}) {
  const source = String(html ?? '').toWellFormed();
  const r = safeInlineJson(runId);
  const m = safeInlineJson(modelId);
  const shim = `<script data-specmark-error-shim="1">(function(){var r=${r},m=${m};function s(msg,l,c){try{window.parent.postMessage({type:'${ARTEFACT_ERROR_MESSAGE_TYPE}',runId:r,modelId:m,message:String(msg||'Unknown runtime error'),line:typeof l==='number'&&l>0?l:null,column:typeof c==='number'&&c>0?c:null},'*');}catch(_){}}window.addEventListener('error',function(e){var msg=(e&&e.error&&(e.error.name&&e.error.message?e.error.name+': '+e.error.message:e.error.message))||(e&&e.message)||'Script error';s(msg,e&&e.lineno,e&&e.colno);});window.addEventListener('unhandledrejection',function(e){var x=e&&e.reason;var msg=x&&typeof x==='object'?(x.name&&x.message?x.name+': '+x.message:x.message||String(x)):String(x||'Unhandled promise rejection');s(msg,null,null);});})();</script>`;
  if (/<head(?:\s[^>]*)?>/i.test(source)) {
    return source.replace(/<head(?:\s[^>]*)?>/i, match => match + shim);
  }
  if (/<html(?:\s[^>]*)?>/i.test(source)) {
    return source.replace(/<html(?:\s[^>]*)?>/i, match => `${match}<head>${shim}</head>`);
  }
  return shim + source;
}

export function formatArtefactError({ message, line, column } = {}) {
  const cleanMessage = String(message ?? '').trim() || t('product.unknownRuntimeError');
  const lineNumber = Number.isInteger(line) && line > 0 ? line : null;
  const colNumber = Number.isInteger(column) && column > 0 ? column : null;
  if (lineNumber && colNumber) return t('product.runtimeErrorLineCol', { message: cleanMessage, line: lineNumber, column: colNumber });
  if (lineNumber) return t('product.runtimeErrorLine', { message: cleanMessage, line: lineNumber });
  return t('product.runtimeError', { message: cleanMessage });
}

const previewErrorListeners = new Set();
let messageListenerTarget = null;

function handlePreviewMessage(event) {
  const data = event?.data;
  if (!data || typeof data !== 'object' || data.type !== ARTEFACT_ERROR_MESSAGE_TYPE) return;
  const runId = String(data.runId ?? '');
  const modelId = String(data.modelId ?? '');
  for (const entry of [...previewErrorListeners]) {
    if (entry.frame.isConnected === false) {
      previewErrorListeners.delete(entry);
      continue;
    }
    if (entry.runId !== runId || entry.modelId !== modelId) continue;
    if (event.source && entry.frame.contentWindow && event.source !== entry.frame.contentWindow) continue;
    entry.onError(data);
  }
}

function registerPreviewErrorListener(entry) {
  const target = typeof globalThis.window?.addEventListener === 'function'
    ? globalThis.window
    : (typeof globalThis.addEventListener === 'function' ? globalThis : null);
  if (target && messageListenerTarget !== target) {
    messageListenerTarget?.removeEventListener?.('message', handlePreviewMessage);
    target.addEventListener('message', handlePreviewMessage);
    messageListenerTarget = target;
  }
  for (const existing of [...previewErrorListeners]) {
    if (existing.frame.isConnected === false) previewErrorListeners.delete(existing);
  }
  previewErrorListeners.add(entry);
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
  const title = node('summary', '', t('product.fullResponseAndSource'));
  details.append(title, inertAnswer(lane.output));
  if (svg) {
    const image = node('img', 'product-preview');
    image.alt = t('product.staticPreviewAlt', { title: brief.title });
    image.addEventListener('error', () => {
      image.remove();
      title.textContent = t('product.previewUnavailable');
      details.open = true;
    });
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg.toWellFormed());
    section.append(image);
  }
  if (html) {
    const runId = String(run?.id ?? '');
    const modelId = String(lane?.modelId ?? '');
    const errorBanner = node('div', 'product-runtime-errors');
    errorBanner.setAttribute('role', 'alert');
    errorBanner.hidden = true;
    const errorTitle = node('strong', 'product-runtime-errors-title', t('product.runtimeErrorTitle'));
    const errorList = node('ul', 'product-runtime-errors-list');
    errorBanner.append(errorTitle, errorList);
    const seenErrors = new Map();

    const frame = node('iframe', 'product-frame');
    frame.title = t('product.interactivePreviewTitle', { title: brief.title });
    frame.setAttribute('sandbox', 'allow-scripts allow-downloads');
    frame.setAttribute('loading', 'lazy');
    frame.srcdoc = injectPreviewErrorShim(html, { runId, modelId });
    registerPreviewErrorListener({
      frame,
      runId,
      modelId,
      onError(payload) {
        const text = formatArtefactError(payload);
        const existing = seenErrors.get(text);
        if (existing) {
          existing.count += 1;
          existing.item.textContent = `${text} (×${existing.count})`;
        } else {
          const item = node('li', '', text);
          seenErrors.set(text, { count: 1, item });
          errorList.append(item);
        }
        errorBanner.hidden = false;
      },
    });
    section.append(errorBanner, frame, productActions(run, lane, { html, svg }), node('p', 'product-guidance',
      t('product.guidance')));
  } else if (svg) {
    section.append(productActions(run, lane, { html, svg }));
  }
  section.append(details);
  return section;
}
