import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { recordReview } from '../src/ui/dialogs.js';

class ClassList {
  constructor(owner) {
    this.owner = owner;
    this.set = new Set();
  }

  sync() {
    this.owner._className = [...this.set].join(' ');
  }

  setFromString(value) {
    this.set = new Set(String(value ?? '').split(/\s+/).filter(Boolean));
    this.sync();
  }

  add(...tokens) {
    for (const token of tokens) if (token) this.set.add(token);
    this.sync();
  }

  remove(...tokens) {
    for (const token of tokens) this.set.delete(token);
    this.sync();
  }

  contains(token) {
    return this.set.has(token);
  }
}

class MockNode {
  constructor(tagName) {
    this.tagName = tagName.toUpperCase();
    this.childNodes = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.dataset = {};
    this.classList = new ClassList(this);
    this._className = '';
    this.hidden = false;
    this.disabled = false;
    this.open = false;
    this.value = '';
    this.scrollTop = 0;
  }

  get className() {
    return this._className;
  }

  set className(value) {
    this.classList.setFromString(value);
  }

  set textContent(value) {
    this.childNodes = value === '' || value === undefined || value === null ? [] : [String(value)];
  }

  get textContent() {
    return this.childNodes.map(child => (typeof child === 'string' ? child : child.textContent)).join('');
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }

  append(...children) {
    for (const child of children) {
      if (child === null || child === undefined || child === false) continue;
      if (child instanceof MockNode) child.parent = this;
      this.childNodes.push(child);
    }
  }

  replaceChildren(...children) {
    this.childNodes = [];
    this.append(...children);
  }

  addEventListener(name, listener) {
    if (!this.listeners.has(name)) this.listeners.set(name, []);
    this.listeners.get(name).push(listener);
  }

  removeEventListener(name, listener) {
    const list = this.listeners.get(name);
    if (!list) return;
    const index = list.indexOf(listener);
    if (index >= 0) list.splice(index, 1);
  }

  dispatch(name, event = {}) {
    for (const listener of [...(this.listeners.get(name) ?? [])]) listener(event);
  }

  click() {
    this.dispatch('click', { preventDefault() {} });
  }

  focus() {
    this.focused = true;
  }

  matches(selector) {
    if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
    if (selector.startsWith('#')) return this.id === selector.slice(1);
    return this.tagName === selector.toUpperCase();
  }

  querySelectorAll(selector) {
    const parts = selector.trim().split(/\s+/);
    const matchAll = (root, index) => {
      const results = [];
      for (const child of root.childNodes) {
        if (!(child instanceof MockNode)) continue;
        if (child.matches(parts[index])) {
          if (index === parts.length - 1) results.push(child);
          else results.push(...matchAll(child, index + 1));
        }
        results.push(...matchAll(child, index));
      }
      return results;
    };
    return [...new Set(matchAll(this, 0))];
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  replaceWith(replacement) {
    if (!this.parent) return;
    const index = this.parent.childNodes.indexOf(this);
    if (index >= 0) this.parent.childNodes.splice(index, 1, replacement);
  }

  showModal() {
    this.open = true;
  }

  close() {
    if (!this.open) return;
    this.open = false;
    this.dispatch('close');
  }
}

function setupMockDocument(t) {
  const originalDocument = globalThis.document;
  const dialog = new MockNode('dialog');
  dialog.id = 'dialog';
  const dialogTitle = new MockNode('h2');
  dialogTitle.id = 'dialogTitle';
  const dismiss = new MockNode('button');
  dismiss.id = 'dismiss';
  const dialogForm = new MockNode('form');
  dialogForm.id = 'dialogForm';
  dialog.append(dialogTitle, dismiss, dialogForm);

  const workspace = new MockNode('main');
  const reviewButton = new MockNode('button');
  const reviewWrap = new MockNode('div');
  reviewWrap.className = 'answer-review';
  reviewWrap.append(reviewButton);
  workspace.append(reviewWrap);

  const announcement = new MockNode('div');
  announcement.id = 'announcement';

  const byId = new Map([
    ['dialog', dialog],
    ['dialogTitle', dialogTitle],
    ['dismiss', dismiss],
    ['dialogForm', dialogForm],
    ['announcement', announcement],
  ]);

  globalThis.document = {
    createElement: tag => new MockNode(tag),
    createElementNS: (_ns, tag) => new MockNode(tag),
    createTextNode: text => String(text),
    getElementById: id => byId.get(id) ?? null,
    querySelector: selector => (selector === 'main' ? workspace : null),
  };

  t.after(() => {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  });

  return { dialog, dialogForm, workspace, reviewButton, announcement };
}

const fence = (lang, body) => '```' + lang + '\n' + body + '\n```';
const htmlDoc = '<!doctype html><html lang="en"><body><main><h1>Neon Racer</h1></main></body></html>';
const svgDoc = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60"><rect width="100" height="60" fill="#123456"/></svg>';

test('blind review opens full-viewport split layout with side rail, stage, candidate switching, and rubric submission', async t => {
  const { dialog, dialogForm, workspace, reviewButton, announcement } = setupMockDocument(t);
  const saved = [];
  const run = { id: '11111111-1111-4111-8111-111111111111', scenario: { id: 'BM-12', title: 'Playable WebGL race' } };
  const answers = [
    { modelId: 'secret-alpha-model', output: [fence('html', htmlDoc), fence('svg', svgDoc)].join('\n\n') },
    { modelId: 'secret-beta-model', output: 'Plain text architectural summary without HTML.' },
  ];
  const criteria = [
    { id: 'R1', label: 'Visual craft', description: 'Check polish and composition.' },
    { id: 'R2', label: 'Controls', description: 'Verify responsiveness.' },
  ];

  recordReview(answers, criteria, async payload => { saved.push(payload); }, run, { shuffle: false });

  assert.equal(dialog.open, true);
  assert.equal(workspace.hidden, true);
  assert.equal(dialog.classList.contains('blind-review-dialog'), true);

  const shell = dialogForm.querySelector('.blind-review-shell');
  const rail = dialogForm.querySelector('.blind-review-rail');
  const stage = dialogForm.querySelector('.blind-review-stage');
  assert.ok(shell, 'split shell should exist');
  assert.ok(rail, 'side rail should exist');
  assert.ok(stage, 'artefact stage should exist');

  // Verify candidate labels and blindness (no model IDs exposed anywhere in DOM or open-in-new-tab href)
  const tabs = rail.querySelectorAll('.blind-review-candidate');
  assert.equal(tabs.length, 2);
  assert.equal(tabs[0].textContent, 'Response A');
  assert.equal(tabs[1].textContent, 'Response B');
  assert.equal(tabs[0].getAttribute('aria-selected'), 'true');
  assert.equal(tabs[1].getAttribute('aria-selected'), 'false');
  assert.doesNotMatch(dialogForm.textContent, /secret-alpha-model|secret-beta-model/);

  const frame = stage.querySelector('.blind-review-stage-frame');
  assert.ok(frame, 'HTML artefact should render full-bleed iframe in stage');
  assert.equal(frame.getAttribute('sandbox'), 'allow-scripts allow-downloads');
  assert.equal(frame.srcdoc, htmlDoc + '\n');

  const openLink = stage.querySelector('.product-open-tab');
  assert.ok(openLink, 'stage bar should include Open in new tab');
  assert.equal(openLink.href, '#', 'blind review must use Blob URL rather than leaking modelId in href');

  // Toggle to Source view and back to Preview
  const viewButtons = stage.querySelectorAll('.blind-review-view-toggle');
  assert.equal(viewButtons.length, 3);
  viewButtons[2].click(); // Source
  assert.ok(dialogForm.querySelector('.blind-review-stage-source'), 'source view should render');
  dialogForm.querySelectorAll('.blind-review-view-toggle')[0].click(); // Preview
  assert.ok(dialogForm.querySelector('.blind-review-stage-frame'), 'preview iframe should return');

  // Enter draft on Response A, switch to Response B, verify text-only stage, switch back and verify draft preserved
  const selectsA = dialogForm.querySelectorAll('select');
  selectsA[0].value = '5';
  selectsA[0].dispatch('change');
  selectsA[1].value = '4';
  selectsA[1].dispatch('change');
  const reviewerInput = dialogForm.querySelectorAll('input').find(node => node.name === 'reviewer');
  reviewerInput.value = 'Thomas';
  reviewerInput.dispatch('input');

  // Switch to Response B (text-only response)
  dialogForm.querySelectorAll('.blind-review-candidate')[1].click();
  assert.equal(dialogForm.querySelectorAll('.blind-review-candidate')[1].getAttribute('aria-selected'), 'true');
  assert.equal(dialogForm.querySelector('.blind-review-stage-frame'), null);
  const textStage = dialogForm.querySelector('.blind-review-stage-text');
  assert.ok(textStage, 'text-only candidate should render cleanly in text stage');
  assert.match(textStage.textContent, /Plain text architectural summary/);

  // Switch back to Response A and verify draft ratings survived
  dialogForm.querySelectorAll('.blind-review-candidate')[0].click();
  assert.equal(dialogForm.querySelectorAll('select')[0].value, '5');
  assert.equal(dialogForm.querySelectorAll('select')[1].value, '4');

  // Submit Response A -> advances automatically to Response B
  await dialogForm.onsubmit({ preventDefault() {} });
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0], {
    modelId: 'secret-alpha-model',
    reviewer: 'Thomas',
    ratings: { R1: 5, R2: 4 },
    blind: true,
  });
  assert.equal(dialog.open, true);
  assert.equal(dialogForm.querySelectorAll('.blind-review-candidate')[1].getAttribute('aria-selected'), 'true');
  assert.equal(dialogForm.querySelectorAll('.blind-review-candidate')[0].classList.contains('is-saved'), true);

  // Fill and submit Response B -> closes dialog and restores workspace
  const selectsB = dialogForm.querySelectorAll('select');
  selectsB[0].value = '3';
  selectsB[0].dispatch('change');
  selectsB[1].value = '4';
  selectsB[1].dispatch('change');
  const noteB = dialogForm.querySelectorAll('textarea').find(node => node.name === 'note:R1');
  noteB.value = 'Clear summary.';
  noteB.dispatch('input');

  await dialogForm.onsubmit({ preventDefault() {} });
  assert.equal(saved.length, 2);
  assert.deepEqual(saved[1], {
    modelId: 'secret-beta-model',
    reviewer: 'Thomas',
    ratings: { R1: 3, R2: 4 },
    notes: { R1: 'Clear summary.' },
    blind: true,
  });
  assert.equal(dialog.open, false);
  assert.equal(dialog.classList.contains('blind-review-dialog'), false);
  assert.equal(workspace.hidden, false);
  assert.equal(reviewButton.focused, true);
  assert.equal(announcement.textContent, 'Blind review closed.');
});

test('blind-review.css is linked in index.html and defines full-viewport split and mobile stacking rules', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/ui/blind-review.css', import.meta.url), 'utf8');
  assert.match(html, /href="\/src\/ui\/blind-review\.css"/);
  assert.match(css, /width:\s*100vw/);
  assert.match(css, /height:\s*100dvh/);
  assert.match(css, /width:\s*360px/);
  assert.match(css, /@media\s*\(max-width:\s*899px\)/);
  assert.match(css, /overflow-x:\s*clip/);
});
