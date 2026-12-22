import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exampleOutput, materializeScenario } from '../src/scenarios.js';
import { creativeBriefs } from '../src/scenarios/creative-briefs.js';
import { exampleRun } from '../src/ui/example.js';
import { finalProduct, productPoster } from '../src/ui/product.js';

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
const live = { scenario, models: [{ id: 'hidden-provider', label: 'Hidden Provider' }] };
const fence = (label, source, marker = '```') => marker + label + '\n' + source + '\n' + marker;
const poster = body => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 3 2">' + body + '</svg>';
const svg = poster('<defs><linearGradient id="shine"><stop stop-color="#fff"/></linearGradient></defs><rect width="3" height="2" fill="url(#shine)"/>');

test('live product downloads the entire HTML fence as inert plain text and uses a static image', t => {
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
  const [button] = product.querySelectorAll('button');
  const [details] = product.querySelectorAll('details');
  assert.equal(preview.src, 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg));
  assert.equal(frame.attributes.get('sandbox'), 'allow-scripts allow-downloads');
  assert.equal(frame.srcdoc, html + '\n');
  assert.equal(button.type, 'button');
  assert.equal(button.textContent, 'Download HTML as text');
  assert.match(product.textContent, /text editor/);
  assert.equal(details.open, false);
  assert.equal(details.querySelectorAll('script').length, 0);
  assert.equal(details.querySelectorAll('img').length, 0);
  assert.equal(details.querySelectorAll('a').length, 0);
  assert.equal(details.querySelectorAll('code')[0].textContent, html + '\n');
  assert.equal(downloads.length, 0);

  button.click();
  const [download] = downloads;
  assert.equal(download.download, 'final-product.html.txt');
  assert.equal(download.target, undefined);
  assert.equal(download.href, 'data:text/plain;charset=utf-8,' + encodeURIComponent(html + '\n'));
  assert.doesNotMatch(product.textContent + download.download + preview.alt, /hidden.provider/i);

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
