import assert from 'node:assert/strict';
import test from 'node:test';
import { requestBody } from '../src/ui/runs.js';
import { modelSetting, providerGroup, selectedSettings, setupModelPicker } from '../src/ui/setup.js';

function createFakeElement(tag) {
  const classes = new Set();
  const el = {
    tagName: tag.toUpperCase(),
    nodeName: tag,
    className: '',
    attributes: {},
    dataset: {},
    children: [],
    options: [],
    hidden: false,
    disabled: false,
    checked: false,
    value: '',
    textContent: '',
    classList: {
      add(...names) { for (const name of names) classes.add(name); el.className = [...classes].join(' '); },
      remove(...names) { for (const name of names) classes.delete(name); el.className = [...classes].join(' '); },
      toggle(name, force) {
        const active = force === undefined ? !classes.has(name) : Boolean(force);
        if (active) classes.add(name);
        else classes.delete(name);
        el.className = [...classes].join(' ');
        return active;
      },
      contains(name) { return classes.has(name); },
    },
    setAttribute(key, value) { this.attributes[key] = String(value); },
    getAttribute(key) { return this.attributes[key]; },
    append(...items) {
      for (const item of items) {
        if (item == null || item === false) continue;
        if (typeof item === 'string') {
          this.textContent += item;
          this.children.push(item);
        } else {
          this.children.push(item);
          if (item.tagName === 'OPTION') this.options.push(item);
        }
      }
    },
    replaceChildren(...items) {
      this.children = [];
      this.options = [];
      this.textContent = '';
      this.append(...items);
    },
    before() {},
    focus() {},
  };
  Object.defineProperty(el, 'className', {
    get() { return [...classes].join(' '); },
    set(value) {
      classes.clear();
      for (const token of String(value ?? '').split(/\s+/).filter(Boolean)) classes.add(token);
    },
  });
  return el;
}

function walk(node, visit) {
  if (!node || typeof node !== 'object') return;
  visit(node);
  for (const child of node.children ?? []) walk(child, visit);
}

function findAll(root, predicate) {
  const matches = [];
  walk(root, node => { if (predicate(node)) matches.push(node); });
  return matches;
}

test('inline model cards render reasoning, temperature, and max tokens dropdowns directly with no Advanced settings button', () => {
  const prevDocument = globalThis.document;
  const prevOption = globalThis.Option;
  globalThis.document = {
    createElement: tag => createFakeElement(tag),
    createElementNS: (_ns, tag) => createFakeElement(tag),
  };
  globalThis.Option = class FakeOption {
    constructor(text, value = '') {
      this.tagName = 'OPTION';
      this.textContent = String(text);
      this.value = String(value);
    }
  };

  try {
    const list = createFakeElement('ul');
    const filter = createFakeElement('input');
    const all = createFakeElement('button');
    const clear = createFakeElement('button');
    const empty = createFakeElement('p');
    const summary = createFakeElement('span');
    const providerTabs = createFakeElement('div');

    const models = [
      { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', provider: 'OpenAI', efforts: ['low', 'medium', 'high', 'xhigh'], modes: ['fast'] },
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', provider: 'Anthropic', efforts: ['low', 'medium', 'high', 'max'] },
      { id: 'gemini-4-neon', label: 'Gemini 4 Neon', provider: 'Google Gemini', efforts: ['low', 'medium', 'high'] },
      { id: 'kimi-k2', label: 'Kimi K2', provider: 'Kimi', efforts: ['low', 'medium', 'high'] },
    ];
    let selected = ['gpt-6.2-sol'];
    let settings = {};

    const update = setupModelPicker(
      { list, filter, all, clear, empty, summary, providerTabs },
      {
        toggle(id, checked) {
          selected = checked ? [...new Set([...selected, id])] : selected.filter(item => item !== id);
          update(models, selected, settings, false);
        },
        select(ids) {
          selected = ids;
          update(models, selected, settings, false);
        },
        effort(id, value) {
          settings = modelSetting(settings, id, 'effort', value);
          update(models, selected, settings, false);
        },
        mode(id, value) {
          settings = modelSetting(settings, id, 'mode', value);
          update(models, selected, settings, false);
        },
        setting(id, name, value) {
          settings = modelSetting(settings, id, name, value);
          update(models, selected, settings, false);
        },
      },
    );

    update(models, selected, settings, false);

    // Cards rendered with zero Advanced settings buttons anywhere.
    const cards = findAll(list, node => node.classList?.contains('setup-model-card'));
    assert.equal(cards.length, 4);
    const advancedButtons = findAll(list, node =>
      node.classList?.contains('settings-button')
      || /advanced settings/i.test(node.getAttribute?.('aria-label') ?? ''));
    assert.equal(advancedButtons.length, 0);

    // Provider filter pills rendered and filter cards accurately.
    assert.equal(providerTabs.hidden, false);
    const pills = findAll(providerTabs, node => node.classList?.contains('setup-provider-pill'));
    assert.deepEqual(pills.map(pill => pill.dataset.provider), ['All', 'OpenAI', 'Anthropic', 'Google Gemini', 'Kimi']);

    const anthropicPill = pills.find(pill => pill.dataset.provider === 'Anthropic');
    anthropicPill.onclick();
    assert.deepEqual(cards.filter(card => !card.hidden).map(card => card.dataset.modelId), ['claude-opus-5-5']);

    // Switching back to All restores all cards.
    pills[0].onclick();
    assert.equal(cards.filter(card => !card.hidden).length, 4);

    // Changing inline dropdowns on an unselected card auto-selects it and persists into start payload.
    const claudeCard = cards.find(card => card.dataset.modelId === 'claude-opus-5-5');
    const effortSelect = findAll(claudeCard, node => node.tagName === 'SELECT' && node.name === 'effort')[0];
    const tempSelect = findAll(claudeCard, node => node.tagName === 'SELECT' && node.name === 'temperature')[0];
    const maxTokensSelect = findAll(claudeCard, node => node.tagName === 'SELECT' && node.name === 'maxTokens')[0];
    assert.ok(effortSelect && tempSelect && maxTokensSelect);
    assert.deepEqual(effortSelect.options.map(opt => opt.value), ['', 'low', 'medium', 'high', 'max']);

    effortSelect.value = 'high';
    effortSelect.onchange();
    tempSelect.value = '0.2';
    tempSelect.onchange();
    maxTokensSelect.value = '8192';
    maxTokensSelect.onchange();

    assert.deepEqual(selected, ['gpt-6.2-sol', 'claude-opus-5-5']);
    const payload = requestBody(
      { id: 'BM-08', version: 1 },
      '2026-12-22T23:30:00.000Z',
      selected,
      'Benchmark prompt',
      selectedSettings(settings, selected),
      'auto',
    );
    assert.deepEqual(payload.settings, {
      byModel: {
        'claude-opus-5-5': { effort: 'high', temperature: 0.2, maxTokens: 8192 },
      },
    });
    assert.equal(providerGroup({ provider: 'moonshot' }), 'Kimi');
    assert.equal(providerGroup({ steps: ['a', 'b'] }), 'Routes');
  } finally {
    globalThis.document = prevDocument;
    globalThis.Option = prevOption;
  }
});
