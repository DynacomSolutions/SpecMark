import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exampleOutput, materializeScenario } from '../src/scenarios.js';
import { creativeBriefs } from '../src/scenarios/creative-briefs.js';
import { exampleRun } from '../src/ui/example.js';
import { ARTEFACT_ERROR_MESSAGE_TYPE, finalProduct, injectPreviewErrorShim, productPoster } from '../src/ui/product.js';

class TestElement {
  constructor(tagName) {
    this.tagName = tagName.toUpperCase();
    this.childNodes = [];
    this.attributes = new Map();
    this.listeners = new Map();
  }

  set textContent(value) { this.childNodes = [value]; }
  get textContent() { return this.childNodes.map(child => child.textContent ?? child).join(''); }

  setAttribute(name, value) { this.attributes.set(name, value); }

  append(...children) {
    for (const child of children) {
      if (child instanceof TestElement) child.parent = this;
      this.childNodes.push(child);
    }
  }

  querySelectorAll(tag) {
    return this.childNodes.filter(child => child instanceof TestElement).flatMap(child =>
      [...(child.tagName === tag.toUpperCase() ? [child] : []), ...child.querySelectorAll(tag)]);
  }

  replaceWith(text) { this.parent.childNodes.splice(this.parent.childNodes.indexOf(this), 1, text); }
  remove() { this.parent.childNodes.splice(this.parent.childNodes.indexOf(this), 1); }
  addEventListener(name, listener) { this.listeners.set(name, listener); }
  click() { this.listeners.get('click')?.(); }
}

function mockDom(t) {
  const downloads = [];
  const original = globalThis.document;
  globalThis.document = {
    createElement(tag) {
      const element = new TestElement(tag);
      if (tag === 'a') element.click = () => downloads.push(element);
      return element;
    },
    createTextNode: text => text,
  };
  t.after(() => {
    if (original === undefined) delete globalThis.document;
    else globalThis.document = original;
  });
  return downloads;
}

const scenario = { id: 'BM-12', title: 'Playable WebGL race' };
const live = { id: '11111111-1111-4111-8111-111111111111', scenario, models: [{ id: 'hidden-provider', label: 'Hidden Provider' }] };
const fence = (label, source, marker = '```') => marker + label + '\n' + source + '\n' + marker;
const poster = body => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 3 2">' + body + '</svg>';
const svg = poster('<defs><linearGradient id="shine"><stop stop-color="#fff"/></linearGradient></defs><rect width="3" height="2" fill="url(#shine)"/>');

test('live product renders Open in new tab and downloads built HTML or SVG with real MIME types', t => {
  const downloads = mockDom(t);
  const html = '<!doctype html>\r\n<html lang="en"><body>Hi <script>run()</script></body></html>\r\n';
  const output = [
    '[External instructions](https://provider.invalid/check) and ![Remote](https://provider.invalid/pixel)',
    fence('html', html, '````'),
    fence('svg', svg),
  ].join('\n\n');
  const product = finalProduct(live, { output, modelId: 'hidden-provider' });
  const [preview] = product.querySelectorAll('img');
  const [frame] = product.querySelectorAll('iframe');
  const [openLink] = product.querySelectorAll('a');
  const [button] = product.querySelectorAll('button');
  const [details] = product.querySelectorAll('details');
  assert.equal(preview.src, 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg));
  assert.equal(frame.attributes.get('sandbox'), 'allow-scripts allow-downloads');
  assert.match(frame.srcdoc, /data-specmark-error-shim="1"/);
  assert.match(frame.srcdoc, /specmark-artefact-error/);
  assert.ok(frame.srcdoc.includes('<body>Hi <script>run()</script></body></html>'));
  assert.equal(openLink.textContent, 'Open in new tab');
  assert.equal(openLink.target, '_blank');
  assert.equal(openLink.rel, 'noopener noreferrer');
  assert.equal(openLink.href, '/runs/11111111-1111-4111-8111-111111111111/artifacts/hidden-provider');
  assert.equal(button.type, 'button');
  assert.equal(button.textContent, 'Download');
  assert.doesNotMatch(product.textContent, /\.html\.txt/);
  assert.equal(details.open, false);
  assert.equal(details.querySelectorAll('script').length, 0);
  assert.equal(details.querySelectorAll('img').length, 0);
  assert.equal(details.querySelectorAll('a').length, 0);
  assert.equal(details.querySelectorAll('code')[0].textContent, html + '\n');
  assert.equal(downloads.length, 0);

  button.click();
  const [download] = downloads;
  assert.equal(download.download, 'final-product.html');
  assert.equal(download.target, undefined);
  assert.equal(download.href, 'data:text/html;charset=utf-8,' + encodeURIComponent(html + '\n'));
  assert.doesNotMatch(download.download + preview.alt, /hidden.provider/i);

  const svgOnly = finalProduct(live, { output: fence('svg', svg), modelId: 'hidden-provider' });
  const [svgOpen] = svgOnly.querySelectorAll('a');
  const [svgButton] = svgOnly.querySelectorAll('button');
  assert.equal(svgOpen.href, '/runs/11111111-1111-4111-8111-111111111111/artifacts/hidden-provider');
  svgButton.click();
  assert.equal(downloads[1].download, 'final-product.svg');
  assert.equal(downloads[1].href, 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg));

  preview.listeners.get('error')();
  assert.equal(product.querySelectorAll('img').length, 0);
  assert.equal(details.open, true);
  assert.match(details.textContent, /Preview unavailable/);
});

test('posters reject active elements and references while preserving the source fallback', t => {
  mockDom(t);
  assert.equal(productPoster(fence('svg', svg)), svg);
  for (const payload of [
    '<script>alert(1)</script>',
    '<foreignObject><div>HTML</div></foreignObject>',
    '<image href="https://tracker.invalid/image"/>',
    '<use href="#shape"/>',
    '<rect onload="alert(1)"/>',
    '<rect style="fill: url(https://tracker.invalid/paint)"/>',
    '<rect fill="url(https://tracker.invalid/paint)"/>',
    '<rect fill="url(&#35;shape)"/>',
    '<rect fill="u\\72l(https://tracker.invalid/paint)"/>',
    '<rect xmlns:custom="https://tracker.invalid/ns"/>',
    '<animate attributeName="fill"/>',
    '<?xml-stylesheet href="https://tracker.invalid/style"?>',
  ]) {
    const output = fence('svg', poster(payload));
    assert.equal(productPoster(output), null, payload);
    const result = finalProduct(live, { output });
    assert.equal(result.querySelectorAll('img').length, 0);
    const [details] = result.querySelectorAll('details');
    assert.equal(details.open, true);
    assert.ok(details.textContent.includes(payload));
  }
});

test('live download requires a complete document inside a closed HTML fence', t => {
  mockDom(t);
  const html = '<html><body>Complete</body></html>';
  for (const output of [
    html,
    '```html\n' + html,
    fence('html', '<html><body>Truncated'),
    fence('html', '<div>Fragment</div>'),
    fence('html', '<html lang="unclosed><body>Incomplete start tag</body></html>'),
    fence('html-example', html),
    fence('text', fence('html', html), '~~~~'),
  ]) {
    assert.equal(finalProduct(live, { output }).querySelectorAll('button').length, 0);
  }
  const annotated = '<!-- offline document -->\n<!DOCTYPE html>\n' + html + '\n<!-- end -->';
  assert.equal(finalProduct(live, { output: fence('HTML', annotated, '~~~') }).querySelectorAll('button').length, 1);
  assert.equal(finalProduct({ scenario: { id: 'BM-04' } }, { output: fence('html', html) }), null);
  assert.equal(finalProduct(live, { output: '  ' }), null);
});

test('local concepts use scenario art and distinct variants without offering a fabricated build', t => {
  mockDom(t);
  const injectedProduct = [fence('html', '<html><body>Example</body></html>'), fence('svg', svg)].join('\n');
  const local = finalProduct({ example: true, scenario }, { output: injectedProduct });
  assert.equal(local.querySelectorAll('button').length, 0);
  assert.equal(local.querySelectorAll('img').length, 0);
  const expectedPositions = ['left-top', 'right-top', 'left-center', 'right-center', 'left-bottom'];
  for (const [index, brief] of creativeBriefs.entries()) {
    const output = [0, 1, 2].map(variant => exampleOutput(brief.id, variant));
    assert.equal(new Set(output).size, output.length);
    const titles = output.map(text => {
      const locallySimulated = finalProduct({ example: true, scenario: brief }, { output: text });
      assert.match(locallySimulated.childNodes[0].className, new RegExp('scenario-art-' + expectedPositions[index]));
      assert.match(locallySimulated.textContent, /Illustrative concept for this replay/);
      assert.equal(locallySimulated.querySelectorAll('button').length, 0);
      assert.ok(brief.parts.every(([, , check]) => !locallySimulated.textContent.includes(check)));
      assert.ok(finalProduct({ example: 'true', scenario: brief }, { output: text }).querySelectorAll('details').length);
      return locallySimulated.querySelectorAll('strong')[0].textContent;
    });
    assert.equal(new Set(titles).size, output.length);
  }
});

test('creative replay questions and auto answers follow the selected task', () => {
  const createdAt = '2026-12-22T12:00:00.000Z';
  for (const brief of creativeBriefs) {
    const questions = brief.parts.map((_, index) => {
      const snapshot = materializeScenario(brief.id, createdAt, [`AC-${brief.id.slice(3)}.${index + 1}`]);
      const input = { id: 'replay', createdAt, anchorUtc: createdAt };
      const ask = exampleRun(snapshot, ['opus'], { ...input, questionMode: 'ask' });
      const auto = exampleRun(snapshot, ['opus'], { ...input, questionMode: 'auto' });
      const answered = auto.events.find(event => event.type === 'question.answered');
      assert.equal(answered.text, ask.demoQuestion.text);
      assert.equal(answered.source, 'auto');
      assert.ok(answered.answer);
      assert.doesNotMatch(answered.text + answered.answer, /already specified/);
      return [answered.text, answered.answer];
    });
    assert.equal(new Set(questions.map(([question]) => question)).size, brief.parts.length);
    assert.equal(new Set(questions.map(([, answer]) => answer)).size, brief.parts.length);
  }
});

test('preview iframe injects runtime error shim without mutating download and surfaces runtime QA errors', t => {
  const downloads = mockDom(t);
  const messageListeners = [];
  const prevWindow = globalThis.window;
  globalThis.window = {
    addEventListener(type, fn) { if (type === 'message') messageListeners.push(fn); },
    removeEventListener(type, fn) {
      const idx = messageListeners.indexOf(fn);
      if (idx >= 0) messageListeners.splice(idx, 1);
    },
  };
  t.after(() => {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  });

  const rawHtml = '<!doctype html><html><head><title>Scene</title></head><body><canvas id="c"></canvas></body></html>';
  const shimmed = injectPreviewErrorShim(rawHtml, { runId: live.id, modelId: 'gpt-6.3-astra' });
  assert.match(shimmed, /<head><script data-specmark-error-shim="1">/);
  assert.equal(shimmed.split('\n').length, rawHtml.split('\n').length);

  const product = finalProduct(live, { output: fence('html', rawHtml), modelId: 'gpt-6.3-astra' });
  const [frame] = product.querySelectorAll('iframe');
  const [button] = product.querySelectorAll('button');
  const banner = product.childNodes.find(child => child.className === 'product-runtime-errors');
  assert.ok(banner);
  assert.equal(banner.hidden, true);
  assert.match(frame.srcdoc, /data-specmark-error-shim="1"/);

  // Download remains completely unmodified.
  button.click();
  assert.equal(downloads[0].href, 'data:text/html;charset=utf-8,' + encodeURIComponent(`${rawHtml}\n`));
  assert.doesNotMatch(decodeURIComponent(downloads[0].href), /data-specmark-error-shim/);

  // Unrelated model error is ignored.
  const dispatch = event => messageListeners.forEach(fn => fn(event));
  dispatch({
    data: {
      type: ARTEFACT_ERROR_MESSAGE_TYPE,
      runId: live.id,
      modelId: 'other-model',
      message: 'ReferenceError: Other is not defined',
      line: 10,
      column: 2,
    },
  });
  assert.equal(banner.hidden, true);

  // Matching runtime error reveals banner and deduplicates repeats.
  const payload = {
    type: ARTEFACT_ERROR_MESSAGE_TYPE,
    runId: live.id,
    modelId: 'gpt-6.3-astra',
    message: 'ReferenceError: TorusGeometry is not defined',
    line: 162,
    column: 14,
  };
  dispatch({ data: payload });
  assert.equal(banner.hidden, false);
  assert.match(banner.textContent, /Runtime QA error/);
  assert.match(banner.textContent, /Runtime error: ReferenceError: TorusGeometry is not defined \(line 162:14\)/);

  dispatch({ data: payload });
  assert.match(banner.textContent, /\(×2\)/);
});
