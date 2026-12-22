import assert from 'node:assert/strict';
import test from 'node:test';
import { requestBody } from '../src/ui/runs.js';
import { modelSetting, selectedSettings, setupModelPicker } from '../src/ui/setup.js';

function createFakeElement(tag) {
  const classes = new Set();
  const el = {
    tagName: tag.toUpperCase(),
    nodeName: tag,
    children: [],
    attributes: {},
    dataset: {},
    value: '',
    checked: false,
    disabled: false,
    hidden: false,
    textContent: '',
    parentNode: null,
    classList: {
      add(...names) { for (const name of names) classes.add(name); },
      remove(...names) { for (const name of names) classes.delete(name); },
      toggle(name, force) {
        const next = force === undefined ? !classes.has(name) : Boolean(force);
        if (next) classes.add(name);
        else classes.delete(name);
        return next;
      },
      contains(name) { return classes.has(name); },
    },
    get className() { return [...classes].join(' '); },
    set className(value) {
      classes.clear();
      for (const name of String(value).split(/\s+/).filter(Boolean)) classes.add(name);
    },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    getAttribute(name) { return this.attributes[name] ?? null; },
    append(...items) {
      for (const item of items) {
        if (item == null || item === false) continue;
        if (typeof item === 'string') {
          this.textContent += item;
          continue;
        }
        item.parentNode = this;
        this.children.push(item);
      }
    },
    replaceChildren(...items) {
      this.children = [];
      this.textContent = '';
      this.append(...items);
    },
    before() {},
    focus() {},
  };
  return el;
}

function walk(root, predicate, found = []) {
  if (predicate(root)) found.push(root);
  for (const child of root.children ?? []) walk(child, predicate, found);
  return found;
}

function installFakeDom() {
  const previousDocument = globalThis.document;
  const previousOption = globalThis.Option;
  globalThis.document = {
    activeElement: null,
    createElement: tag => createFakeElement(tag),
    createElementNS: (_ns, tag) => createFakeElement(tag),
  };
  globalThis.Option = function Option(label, value) {
    const opt = createFakeElement('option');
    opt.label = label;
    opt.textContent = label;
    opt.value = value;
    return opt;
  };
  return () => {
    globalThis.document = previousDocument;
    globalThis.Option = previousOption;
  };
}

test('inline model cards render reasoning, temperature and max tokens directly with no hidden Advanced settings button', t => {
  const restore = installFakeDom();
  t.after(restore);

  const models = [
    { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', provider: 'OpenAI', efforts: ['low', 'medium', 'high', 'xhigh'], modes: ['fast'] },
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', provider: 'Anthropic', efforts: ['low', 'medium', 'high', 'max'] },
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon', provider: 'Google Gemini', efforts: ['minimal', 'low', 'medium', 'high'] },
  ];

  const list = createFakeElement('ul');
  const filter = createFakeElement('input');
  const all = createFakeElement('button');
  const clear = createFakeElement('button');
  const empty = createFakeElement('p');
  const summary = createFakeElement('span');
  const providers = createFakeElement('div');

  let selected = ['gpt-6.2-sol'];
  let settings = {};
  const rerender = () => update(models, selected, settings, false);
  const update = setupModelPicker({ list, filter, all, clear, empty, summary, providers }, {
    toggle(id, checked) {
      selected = checked ? [...new Set([...selected, id])] : selected.filter(item => item !== id);
      rerender();
    },
    select(ids) {
      selected = ids;
      rerender();
    },
    setting(id, name, value) {
      settings = modelSetting(settings, id, name, value);
      rerender();
    },
  });

  rerender();

  // Verify cards rendered and NO hidden "Advanced settings" button exists anywhere.
  const cards = walk(list, el => el.classList.contains('setup-model-card'));
  assert.equal(cards.length, 3);
  const advancedButtons = walk(list, el =>
    el.classList.contains('settings-button')
    || (el.attributes['aria-label'] ?? '').toLowerCase().includes('advanced settings'));
  assert.equal(advancedButtons.length, 0);

  // Verify provider filter pills exist and filter cards cleanly.
  const pills = walk(providers, el => el.classList.contains('setup-provider-pill'));
  assert.deepEqual(pills.map(p => p.dataset.provider), ['all', 'openai', 'anthropic', 'gemini']);
  pills.find(p => p.dataset.provider === 'anthropic').onclick();
  assert.equal(cards[0].hidden, true);
  assert.equal(cards[1].hidden, false);
  assert.equal(cards[2].hidden, true);
  pills.find(p => p.dataset.provider === 'all').onclick();
  assert.equal(cards.every(card => !card.hidden), true);

  // Verify changing inline reasoning effort, temperature, and max tokens on an unselected card
  // auto-selects the card and flows straight into the benchmark start payload.
  const claudeCard = cards[1];
  const effortSelect = walk(claudeCard, el => el.name === 'effort')[0];
  const tempInput = walk(claudeCard, el => el.name === 'temperature')[0];
  const maxTokensInput = walk(claudeCard, el => el.name === 'maxTokens')[0];
  assert.ok(effortSelect && tempInput && maxTokensInput);

  effortSelect.value = 'high';
  effortSelect.onchange();
  tempInput.value = '0.2';
  tempInput.onchange();
  maxTokensInput.value = '16384';
  maxTokensInput.onchange();

  assert.deepEqual(selected, ['gpt-6.2-sol', 'claude-opus-5-5']);
  const payload = requestBody(
    { id: 'BM-04', version: 1 },
    '2026-12-22T23:30:00.000Z',
    selected,
    'Benchmark prompt',
    selectedSettings(settings, selected),
    'auto',
  );
  assert.deepEqual(payload.settings, {
    byModel: {
      'claude-opus-5-5': { effort: 'high', temperature: 0.2, maxTokens: 16384 },
    },
  });
});
