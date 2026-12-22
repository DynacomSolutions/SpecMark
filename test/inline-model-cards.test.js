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
  assert.deepEqual(pills.map(p => p.dataset.provider), ['all', 'openai', 'anthropic', 'google']);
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

test('groups models into provider sections, normalizes Google labels, tracks selected counts across tabs, and renders mode dropdowns', t => {
  const restore = installFakeDom();
  t.after(restore);

  const models = [
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', provider: 'Anthropic', efforts: ['low', 'medium', 'high', 'max'], modes: ['fast', 'ultracode'] },
    { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', provider: 'OpenAI', efforts: ['low', 'medium', 'high', 'xhigh'], modes: ['fast', 'ultrafast'] },
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon', provider: 'Google', efforts: ['minimal', 'low', 'medium', 'high'] },
    { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', provider: 'Google Gemini', efforts: ['low', 'high'] },
  ];

  const list = createFakeElement('ul');
  const filter = createFakeElement('input');
  const all = createFakeElement('button');
  const clear = createFakeElement('button');
  const empty = createFakeElement('p');
  const summary = createFakeElement('span');
  const providers = createFakeElement('div');

  let selected = ['claude-opus-5-5', 'gemini-4-neon'];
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

  // Google and Google Gemini collapse into one Google provider tab and one Google section.
  const tabs = walk(providers, el => el.classList.contains('setup-provider-pill'));
  assert.deepEqual(tabs.map(tab => tab.dataset.provider), ['all', 'anthropic', 'openai', 'google']);
  const googleTab = tabs.find(tab => tab.dataset.provider === 'google');
  const googleCount = walk(googleTab, el => el.classList.contains('setup-provider-count'))[0];
  const googleSelected = walk(googleTab, el => el.classList.contains('setup-provider-selected'))[0];
  assert.equal(googleCount.textContent, '(2)');
  assert.equal(googleSelected.hidden, false);
  assert.equal(googleSelected.textContent, '1 selected');

  const allTab = tabs.find(tab => tab.dataset.provider === 'all');
  const allSelected = walk(allTab, el => el.classList.contains('setup-provider-selected'))[0];
  assert.equal(allSelected.hidden, false);
  assert.equal(allSelected.textContent, '2 selected');

  const openaiTab = tabs.find(tab => tab.dataset.provider === 'openai');
  const openaiSelected = walk(openaiTab, el => el.classList.contains('setup-provider-selected'))[0];
  assert.equal(openaiSelected.hidden, true);

  // When viewing All, models render inside grouped provider sections with headings.
  const sections = walk(list, el => el.classList.contains('setup-provider-section'));
  assert.deepEqual(sections.map(s => s.dataset.providerGroup), ['anthropic', 'openai', 'google']);
  assert.equal(sections.every(s => !s.hidden), true);
  const googleSection = sections.find(s => s.dataset.providerGroup === 'google');
  assert.equal(walk(googleSection, el => el.classList.contains('setup-provider-section-title'))[0].textContent, 'Google');
  assert.equal(walk(googleSection, el => el.classList.contains('setup-provider-section-count'))[0].textContent, '2 models');
  assert.equal(walk(googleSection, el => el.classList.contains('setup-model-card')).length, 2);

  // Selecting OpenAI tab hides other sections and keeps OpenAI section visible.
  openaiTab.onclick();
  assert.equal(sections.find(s => s.dataset.providerGroup === 'anthropic').hidden, true);
  assert.equal(sections.find(s => s.dataset.providerGroup === 'openai').hidden, false);
  assert.equal(sections.find(s => s.dataset.providerGroup === 'google').hidden, true);

  // Mode dropdown renders next to Reasoning effort with clean labels and auto-selects card on change.
  const openaiCard = walk(list, el => el.dataset.modelId === 'gpt-6.2-sol')[0];
  const modeSelect = walk(openaiCard, el => el.name === 'mode')[0];
  assert.ok(modeSelect);
  assert.deepEqual(modeSelect.children.map(opt => opt.label), ['Default', 'Fast', 'Ultra-Fast']);
  modeSelect.value = 'fast';
  modeSelect.onchange();
  assert.equal(selected.includes('gpt-6.2-sol'), true);
  assert.equal(openaiSelected.hidden, false);
  assert.equal(openaiSelected.textContent, '1 selected');
  assert.equal(allSelected.textContent, '3 selected');

  // Claude Opus mode dropdown displays Default, Fast, UltraCode.
  const claudeCard = walk(list, el => el.dataset.modelId === 'claude-opus-5-5')[0];
  const claudeMode = walk(claudeCard, el => el.name === 'mode')[0];
  assert.deepEqual(claudeMode.children.map(opt => opt.label), ['Default', 'Fast', 'UltraCode']);

  // Search filter hides non-matching sections and updates section counts.
  allTab.onclick();
  filter.value = 'carbon';
  filter.oninput();
  assert.equal(sections.find(s => s.dataset.providerGroup === 'anthropic').hidden, true);
  assert.equal(sections.find(s => s.dataset.providerGroup === 'openai').hidden, true);
  assert.equal(googleSection.hidden, false);
  assert.equal(walk(googleSection, el => el.classList.contains('setup-provider-section-count'))[0].textContent, '1 / 2');
});
