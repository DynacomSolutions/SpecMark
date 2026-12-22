import { element, modelMark } from './view.js';
import { modeLabel } from './runs.js';
export { modeLabel };

const effortLabels = {
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
  dynamic: 'Dynamic',
  off: 'Off',
};

export const temperatureOptions = ['0', '0.2', '0.5', '0.7', '1', '1.2'];
export const maxTokensOptions = ['1024', '2048', '4096', '8192', '16384', '32768', '65536'];

export function effortLabel(value) {
  return effortLabels[String(value ?? '').trim().toLowerCase()] ?? String(value ?? '');
}

export function providerGroup(model) {
  if (model?.steps?.length) return 'Routes';
  const raw = typeof model?.provider === 'string' ? model.provider.trim() : '';
  const lower = raw.toLowerCase();
  if (!lower || lower === 'gateway') return 'Gateway';
  if (lower === 'openai' || lower === 'codex') return 'OpenAI';
  if (lower === 'anthropic' || lower === 'anthropic claude' || lower === 'claude') return 'Anthropic';
  if (lower === 'google' || lower === 'google gemini' || lower === 'gemini') return 'Google Gemini';
  if (lower === 'kimi' || lower === 'moonshot' || lower === 'moonshot ai' || lower === 'moonshotai') return 'Kimi';
  if (lower === 'grok' || lower === 'xai' || lower === 'x.ai') return 'Grok';
  if (lower === 'zai' || lower === 'z.ai' || lower === 'zhipu') return 'Z.ai';
  if (lower === 'opencode') return 'OpenCode';
  if (lower === 'bedrock' || lower === 'amazon bedrock' || lower === 'aws bedrock') return 'Amazon Bedrock';
  return raw;
}

export function effortChoices(model) {
  return (model.efforts ?? []).filter(value => typeof value === 'string' && value.trim()
    && !/^ultra[\s_-]*code$/i.test(value.trim()));
}

export function modeChoices(model) {
  return Array.isArray(model.modes) ? model.modes.filter(value => typeof value === 'string' && value.trim()) : [];
}

export function modelSettings(settings, id) {
  return Object.hasOwn(settings.byModel ?? {}, id) ? settings.byModel[id] ?? {} : {};
}

export function modelSetting(settings, id, name, value) {
  const entries = new Map(Object.entries(settings.byModel ?? {}));
  const values = { ...entries.get(id) };
  if (value != null && value !== '') values[name] = value;
  else delete values[name];
  if (Object.keys(values).length) entries.set(id, values);
  else entries.delete(id);
  return { ...settings, byModel: Object.fromEntries(entries) };
}

export function selectedSettings(settings, selected) {
  const { byModel, ...shared } = settings;
  const entries = Object.entries(byModel ?? {}).filter(([id]) => selected.includes(id));
  return entries.length ? { ...shared, byModel: Object.fromEntries(entries) } : shared;
}

export function reasoningComparison(models, selected, settings) {
  const choices = new Map(models.map(model => [model.id, effortChoices(model)]));
  const supportsLevel = (model, level) => choices.get(model.id).includes(level)
    && (!model.steps?.length || model.steps.every(id => choices.get(id)?.includes(level)));
  const active = models.filter(model => selected.includes(model.id));
  const states = new Map(active.map(model => {
    const effort = modelSettings(settings, model.id).effort ?? settings.effort;
    const name = typeof effort === 'string' ? effort.trim().toLowerCase() : '';
    let status;
    if (!choices.get(model.id).length) status = 'No advertised reasoning control';
    else if (!name || name === 'default') status = 'Provider default';
    else if (['dynamic', 'auto', 'automatic'].includes(name)) status = 'Dynamic reasoning';
    else if (name === 'fixed') status = 'Fixed reasoning';
    else if (name === 'unknown' || !choices.get(model.id).includes(effort)) status = 'Unknown reasoning level';
    else if (!supportsLevel(model, effort)) status = 'Partial route support';
    return [model.id, status ? { status } : { level: effort }];
  }));
  const levels = [...new Set([...states.values()].flatMap(state => state.level ? [state.level] : []))];
  const unconfirmed = [...states.values()].some(state => state.status);
  return {
    states, mixed: levels.length > 1, unconfirmed,
    common: levels.filter(level => active.every(model => supportsLevel(model, level))),
  };
}

export function modelSelect(name, options, defaultLabel, label = value => value) {
  const select = element('select', `model-${name}-select`);
  select.name = name;
  select.append(new Option(defaultLabel, ''), ...options.map(value => new Option(label(value), value)));
  return select;
}

function fieldControl(caption, select) {
  return element('label', 'setup-model-field', element('span', '', caption), select);
}

function numericOptionValue(value, allowed) {
  if (!Number.isFinite(value)) return '';
  const text = String(value);
  return allowed.includes(text) ? text : '';
}

function createCard(model, labels, callbacks) {
  const name = model.label ?? model.id;
  const provider = providerGroup(model);
  const subtitle = model.steps?.map(step => labels.get(step) ?? step).join(' → ')
    || [model.provider, model.id].filter(Boolean).join(' · ');
  const checkbox = element('input');
  checkbox.type = 'checkbox';
  checkbox.setAttribute('aria-label', `Use ${name}`);
  checkbox.onchange = () => callbacks.toggle(model.id, checkbox.checked);
  const mark = element('span', 'setup-model-mark', modelMark(model));
  mark.setAttribute('aria-hidden', 'true');
  const label = element('label', 'setup-model-label', checkbox, mark,
    element('span', 'setup-model-name', element('strong', '', name), element('small', '', subtitle)));
  const header = element('div', 'setup-model-card-header', label);

  const controls = element('div', 'setup-model-controls');
  const efforts = effortChoices(model);
  let effort;
  if (efforts.length) {
    effort = modelSelect('effort', efforts, 'Default', effortLabel);
    effort.setAttribute('aria-label', `Reasoning effort for ${name}`);
    effort.onchange = () => {
      const value = effort.value;
      if (value && !checkbox.checked) callbacks.toggle(model.id, true);
      callbacks.effort(model.id, value);
    };
    controls.append(fieldControl('Reasoning', effort));
  }

  const modes = modeChoices(model);
  let mode;
  if (modes.length) {
    mode = modelSelect('mode', modes, 'Default', modeLabel);
    mode.setAttribute('aria-label', `Mode for ${name}`);
    mode.onchange = () => {
      const value = mode.value;
      if (value && !checkbox.checked) callbacks.toggle(model.id, true);
      callbacks.mode(model.id, value);
    };
    controls.append(fieldControl('Mode', mode));
  }

  const temperature = modelSelect('temperature', temperatureOptions, 'Default', value => Number(value).toFixed(1));
  temperature.setAttribute('aria-label', `Temperature for ${name}`);
  temperature.onchange = () => {
    const value = temperature.value;
    if (value && !checkbox.checked) callbacks.toggle(model.id, true);
    const parsed = value === '' ? '' : Number(value);
    callbacks.setting?.(model.id, 'temperature', parsed);
  };
  controls.append(fieldControl('Temperature', temperature));

  const maxTokens = modelSelect('maxTokens', maxTokensOptions, 'Default', value => Number(value).toLocaleString('en-US'));
  maxTokens.setAttribute('aria-label', `Max tokens for ${name}`);
  maxTokens.onchange = () => {
    const value = maxTokens.value;
    if (value && !checkbox.checked) callbacks.toggle(model.id, true);
    const parsed = value === '' ? '' : Number(value);
    callbacks.setting?.(model.id, 'maxTokens', parsed);
  };
  controls.append(fieldControl('Max tokens', maxTokens));

  const status = element('small', 'setup-reasoning-state');
  status.hidden = true;
  const card = element('li', 'setup-model-card', header, controls, status);
  card.dataset.modelId = model.id;
  card.dataset.provider = provider;
  return {
    card, checkbox, effort, efforts, mode, modes, temperature, maxTokens, status, model, provider,
    search: `${name} ${model.id} ${provider} ${subtitle}`.toLowerCase(),
  };
}

export function setupModelPicker({ list, filter, all, clear, empty, summary, providerTabs }, callbacks) {
  let catalogue;
  let cards = [];
  let selected = [];
  let locked = true;
  let visible = [];
  let commonLevels = [];
  let activeProvider = 'All';
  let tabButtons = [];

  const message = element('p');
  message.setAttribute('role', 'status');
  const actions = element('div', 'setup-reasoning-actions');
  const advisory = element('div', 'setup-reasoning-advisory', message, actions);
  advisory.id = 'modelReasoningAdvisory';
  advisory.hidden = true;
  list.before(advisory);

  function renderProviderTabs(models) {
    if (!providerTabs) return;
    const counts = new Map();
    for (const model of models) {
      const group = providerGroup(model);
      counts.set(group, (counts.get(group) ?? 0) + 1);
    }
    const groups = [...counts.keys()];
    if (groups.length < 2) {
      activeProvider = 'All';
      tabButtons = [];
      providerTabs.replaceChildren();
      providerTabs.hidden = true;
      return;
    }
    if (activeProvider !== 'All' && !counts.has(activeProvider)) activeProvider = 'All';
    const items = [['All', models.length], ...groups.map(group => [group, counts.get(group)])];
    tabButtons = items.map(([group, count]) => {
      const button = element('button', 'setup-provider-pill', `${group} (${count})`);
      button.type = 'button';
      button.dataset.provider = group;
      button.setAttribute('aria-pressed', String(activeProvider === group));
      button.classList.toggle('active', activeProvider === group);
      button.onclick = () => {
        activeProvider = group;
        updateProviderTabState();
        filterCards();
      };
      return button;
    });
    providerTabs.replaceChildren(...tabButtons);
    providerTabs.hidden = false;
  }

  function updateProviderTabState() {
    for (const button of tabButtons) {
      const pressed = button.dataset.provider === activeProvider;
      button.setAttribute('aria-pressed', String(pressed));
      button.classList.toggle('active', pressed);
      button.disabled = locked;
    }
  }

  function filterCards() {
    const needle = filter.value.trim().toLowerCase();
    visible = cards.filter(item => {
      const matchesProvider = activeProvider === 'All' || item.provider === activeProvider;
      const matchesSearch = !needle || item.search.includes(needle);
      item.card.hidden = !(matchesProvider && matchesSearch);
      return !item.card.hidden;
    });
    empty.hidden = !catalogue || visible.length > 0;
    all.disabled = locked || !visible.length || visible.every(item => item.checkbox.checked);
    clear.disabled = locked || visible.every(item => !item.checkbox.checked);
  }

  filter.oninput = filterCards;
  filter.onkeydown = event => {
    if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) event.preventDefault();
  };
  all.onclick = () => callbacks.select([...new Set([...selected, ...visible.map(item => item.model.id)])]);
  clear.onclick = () => {
    const hidden = new Set(cards.filter(item => item.card.hidden).map(item => item.model.id));
    callbacks.select(selected.filter(id => hidden.has(id)));
  };

  return (models, selection, settings, disabled) => {
    if (catalogue !== models) {
      catalogue = models;
      const labels = new Map(models.map(model => [model.id, model.label ?? model.id]));
      cards = models.map(model => createCard(model, labels, callbacks));
      list.replaceChildren(...cards.map(item => item.card));
      renderProviderTabs(models);
    }
    selected = selection;
    locked = disabled;
    filter.disabled = locked;
    updateProviderTabState();
    const comparison = reasoningComparison(models, selected, settings);
    for (const { card, checkbox, effort, efforts, mode, modes, temperature, maxTokens, status, model } of cards) {
      const checked = selected.includes(model.id);
      const values = modelSettings(settings, model.id);
      const reasoning = comparison.states.get(model.id);
      checkbox.checked = checked;
      checkbox.disabled = locked;
      card.classList.toggle('selected', checked);
      if (mode) {
        mode.value = modes.includes(values.mode) ? values.mode : '';
        mode.disabled = locked;
      }
      if (effort) {
        const value = values.effort ?? settings.effort;
        effort.value = efforts.includes(value) ? value : '';
        effort.disabled = locked;
      }
      temperature.value = numericOptionValue(values.temperature ?? settings.temperature, temperatureOptions);
      temperature.disabled = locked;
      maxTokens.value = numericOptionValue(values.maxTokens ?? settings.maxTokens, maxTokensOptions);
      maxTokens.disabled = locked;
      const state = reasoning?.status ?? '';
      if (status.textContent !== state) status.textContent = state;
      status.hidden = !state;
      card.classList.toggle('reasoning-mismatch', comparison.mixed && Boolean(reasoning?.level));
    }
    advisory.hidden = comparison.states.size < 2 || (!comparison.mixed && !comparison.unconfirmed);
    advisory.classList.toggle('reasoning-mismatch', comparison.mixed);
    const text = advisory.hidden ? '' : [
      comparison.mixed && 'Reasoning levels differ.',
      comparison.unconfirmed && 'Some reasoning levels are unconfirmed.',
      'You can still start the run.',
    ].filter(Boolean).join(' ');
    if (message.textContent !== text) message.textContent = text;
    const matches = advisory.hidden || locked ? [] : comparison.common;
    if (matches.length !== commonLevels.length || matches.some((level, index) => level !== commonLevels[index])) {
      commonLevels = matches;
      actions.replaceChildren(...matches.map(level => {
        const button = element('button', '', `Match ${effortLabel(level)}`);
        button.type = 'button';
        button.dataset.matchEffort = level;
        button.onclick = () => {
          for (const item of cards.filter(item => item.checkbox.checked && item.effort?.value !== level)) {
            callbacks.effort(item.model.id, level);
          }
          visible.find(item => item.checkbox.checked && item.effort)?.effort.focus();
        };
        return button;
      }));
    }
    const label = `${selected.length} selected`;
    if (summary.textContent !== label) summary.textContent = label;
    filterCards();
  };
}
