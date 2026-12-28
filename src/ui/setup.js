import { element, modelMark } from './view.js';
import { modeLabel } from './runs.js';
import { getLocale, t, tp } from './i18n.js';
export { modeLabel };

const effortLabelKeys = new Map([
  ['minimal', 'effort.minimal'],
  ['low', 'effort.low'],
  ['medium', 'effort.medium'],
  ['high', 'effort.high'],
  ['xhigh', 'effort.xhigh'],
  ['max', 'effort.max'],
  ['off', 'effort.off'],
  ['dynamic', 'effort.dynamic'],
  ['auto', 'effort.auto'],
  ['automatic', 'effort.auto'],
]);

export function effortLabel(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  const key = effortLabelKeys.get(trimmed.toLowerCase());
  return key ? t(key) : (trimmed ? trimmed[0].toUpperCase() + trimmed.slice(1) : '');
}

export function effortChoices(model) {
  return (model.efforts ?? []).filter(value => typeof value === 'string' && value.trim()
    && !/^ultra[\s_-]*code$/i.test(value.trim()));
}

export function modeChoices(model) {
  return Array.isArray(model.modes) ? model.modes.filter(value => typeof value === 'string' && value.trim()) : [];
}

export function providerGroup(model) {
  if (model?.steps?.length) return { key: 'routes', label: t('models.routes') };
  const raw = typeof model?.provider === 'string' ? model.provider.trim() : '';
  const lower = raw.toLowerCase();
  if (lower === 'openai' || lower === 'codex') return { key: 'openai', label: 'OpenAI' };
  if (lower === 'anthropic' || lower === 'anthropic claude' || lower === 'claude') {
    return { key: 'anthropic', label: 'Anthropic' };
  }
  if (lower === 'google gemini' || lower === 'gemini' || lower === 'google') {
    return { key: 'google', label: 'Google' };
  }
  if (lower === 'xai' || lower === 'x.ai' || lower === 'grok') return { key: 'xai', label: 'xAI' };
  if (lower === 'z.ai' || lower === 'zai' || lower === 'zhipu') return { key: 'zai', label: 'Z.ai' };
  if (lower === 'opencode') return { key: 'opencode', label: 'OpenCode' };
  if (lower === 'subq') return { key: 'subq', label: 'SubQ' };
  if (lower === 'localllm') return { key: 'localllm', label: 'LocalLLM' };
  if (lower === 'basalt') return { key: 'basalt', label: 'Basalt' };
  if (['amazon bedrock', 'aws bedrock', 'bedrock'].includes(lower)) return { key: 'bedrock', label: 'Bedrock' };
  return { key: lower || 'other', label: raw || t('models.other') };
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
    if (!choices.get(model.id).length) status = t('models.status.noControl');
    else if (!name || name === 'default') status = t('models.status.providerDefault');
    else if (['dynamic', 'auto', 'automatic'].includes(name)) status = t('models.status.dynamic');
    else if (name === 'fixed') status = t('models.status.fixed');
    else if (name === 'unknown' || !choices.get(model.id).includes(effort)) status = t('models.status.unknown');
    else if (!supportsLevel(model, effort)) status = t('models.status.partialRoute');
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

function inlineField(caption, control) {
  const title = element('span', 'setup-model-field-label', caption);
  return element('label', 'setup-model-field', title, control);
}

function createCard(model, labels, callbacks) {
  const name = model.label ?? model.id;
  const group = providerGroup(model);
  const subtitle = model.steps?.map(step => labels.get(step) ?? step).join(' → ')
    || [model.provider, model.id].filter(Boolean).join(' · ');
  const checkbox = element('input');
  checkbox.type = 'checkbox';
  checkbox.setAttribute('aria-label', t('models.useModel', { name }));
  checkbox.onchange = () => callbacks.toggle(model.id, checkbox.checked);
  const mark = element('span', 'setup-model-mark', modelMark(model));
  mark.setAttribute('aria-hidden', 'true');
  const label = element('label', 'setup-model-label', checkbox, mark,
    element('span', 'setup-model-name', element('strong', '', name), element('small', '', subtitle)));
  const header = element('div', 'setup-model-card-header', label);

  const ensureSelected = () => {
    if (!checkbox.checked) callbacks.toggle(model.id, true);
  };
  const updateSetting = (fieldName, value) => {
    if (typeof callbacks.setting === 'function') callbacks.setting(model.id, fieldName, value);
    else if (fieldName === 'effort' && typeof callbacks.effort === 'function') callbacks.effort(model.id, value);
    else if (fieldName === 'mode' && typeof callbacks.mode === 'function') callbacks.mode(model.id, value);
    if (value !== '' && value != null) ensureSelected();
  };

  const config = element('div', 'setup-model-config');
  const efforts = effortChoices(model);
  let effort;
  if (efforts.length) {
    effort = modelSelect('effort', efforts, t('models.default'), effortLabel);
    effort.setAttribute('aria-label', t('models.reasoningAria', { name }));
    effort.onchange = () => updateSetting('effort', effort.value);
    config.append(inlineField(t('models.reasoning'), effort));
  }

  const modes = modeChoices(model);
  let mode;
  if (modes.length) {
    mode = modelSelect('mode', modes, t('models.default'), modeLabel);
    mode.setAttribute('aria-label', t('models.modeAria', { name }));
    mode.onchange = () => updateSetting('mode', mode.value);
    config.append(inlineField(t('models.mode'), mode));
  }

  const temperature = element('input', 'model-temperature-input');
  temperature.type = 'number';
  temperature.name = 'temperature';
  temperature.min = '0';
  temperature.max = '2';
  temperature.step = '0.1';
  temperature.placeholder = t('models.default');
  temperature.setAttribute('aria-label', t('models.tempAria', { name }));
  temperature.onchange = () => {
    const raw = temperature.value.trim();
    if (!raw) {
      updateSetting('temperature', '');
      return;
    }
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0) updateSetting('temperature', parsed);
  };
  config.append(inlineField(t('models.temp'), temperature));

  const maxTokens = element('input', 'model-max-tokens-input');
  maxTokens.type = 'number';
  maxTokens.name = 'maxTokens';
  maxTokens.min = '1';
  maxTokens.step = '256';
  maxTokens.placeholder = t('models.default');
  maxTokens.setAttribute('aria-label', t('models.maxTokensAria', { name }));
  maxTokens.onchange = () => {
    const raw = maxTokens.value.trim();
    if (!raw) {
      updateSetting('maxTokens', '');
      return;
    }
    const parsed = Number(raw);
    if (Number.isSafeInteger(parsed) && parsed > 0) updateSetting('maxTokens', parsed);
  };
  config.append(inlineField(t('models.maxTokens'), maxTokens));

  const status = element('small', 'setup-reasoning-state');
  status.hidden = true;
  const card = element('li', 'setup-model-card', header, config, status);
  card.dataset.modelId = model.id;
  card.dataset.providerGroup = group.key;
  return {
    card, checkbox, effort, efforts, mode, modes, temperature, maxTokens, status, model, group,
    search: `${name} ${model.id} ${subtitle} ${group.label}`.toLowerCase(),
  };
}

export function setupModelPicker({ list, filter, all, clear, empty, summary, providers }, callbacks) {
  let catalogue;
  let lastLocale = getLocale();
  let cards = [];
  let sections = [];
  let selected = [];
  let locked = true;
  let visible = [];
  let commonLevels = [];
  let activeProvider = 'all';
  let requestedProvider = 'all';
  let providerTabs = [];
  const message = element('p');
  message.setAttribute('role', 'status');
  const actions = element('div', 'setup-reasoning-actions');
  const advisory = element('div', 'setup-reasoning-advisory', message, actions);
  advisory.id = 'modelReasoningAdvisory';
  advisory.hidden = true;
  list.before(advisory);

  function buildSections() {
    const grouped = new Map();
    for (const item of cards) {
      let bucket = grouped.get(item.group.key);
      if (!bucket) {
        bucket = { group: item.group, cards: [] };
        grouped.set(item.group.key, bucket);
      }
      bucket.cards.push(item);
    }
    sections = [...grouped.values()].map(({ group, cards: groupCards }) => {
      const title = element('h4', 'setup-provider-section-title', group.label);
      const countEl = element('span', 'setup-provider-section-count',
        tp('models.count', groupCards.length));
      const selectedEl = element('span', 'setup-provider-section-selected');
      selectedEl.hidden = true;
      const header = element('div', 'setup-provider-section-header', title, countEl, selectedEl);
      const grid = element('ul', 'setup-provider-section-grid', ...groupCards.map(item => item.card));
      grid.setAttribute('aria-label', t('models.groupAria', { provider: group.label }));
      const sectionEl = element('li', 'setup-provider-section', header, grid);
      sectionEl.dataset.providerGroup = group.key;
      return { group, cards: groupCards, element: sectionEl, countEl, selectedEl };
    });
    list.replaceChildren(...sections.map(section => section.element));
  }

  function syncProviderTabStates() {
    for (const tab of providerTabs) {
      const isActive = tab.button.dataset.provider === activeProvider;
      tab.button.classList.toggle('is-active', isActive);
      tab.button.setAttribute('aria-selected', String(isActive));
      tab.button.setAttribute('aria-pressed', String(isActive));
    }
  }

  function renderProviderFilters() {
    if (!providers) return;
    if (requestedProvider !== 'all' && sections.some(section => section.group.key === requestedProvider)) {
      activeProvider = requestedProvider;
    } else if (activeProvider !== 'all' && !sections.some(section => section.group.key === activeProvider)) {
      activeProvider = 'all';
    }
    providers.hidden = sections.length < 2;
    if (providers.hidden) {
      providerTabs = [];
      providers.replaceChildren();
      return;
    }
    const defs = [
      { key: 'all', label: t('models.all'), count: cards.length },
      ...sections.map(section => ({ key: section.group.key, label: section.group.label, count: section.cards.length })),
    ];
    providerTabs = defs.map(group => {
      const labelEl = element('span', 'setup-provider-tab-label', group.label);
      const countEl = element('span', 'setup-provider-count', `(${group.count})`);
      const selectedEl = element('span', 'setup-provider-selected');
      selectedEl.hidden = true;
      const button = element('button', 'setup-provider-pill', labelEl, countEl, selectedEl);
      button.type = 'button';
      button.dataset.provider = group.key;
      button.setAttribute('role', 'tab');
      const active = activeProvider === group.key;
      button.setAttribute('aria-selected', String(active));
      button.setAttribute('aria-pressed', String(active));
      button.classList.toggle('is-active', active);
      button.onclick = () => {
        if (activeProvider === group.key) return;
        activeProvider = group.key;
        requestedProvider = group.key;
        syncProviderTabStates();
        filterCards();
        callbacks.onProviderChange?.(activeProvider);
      };
      return { key: group.key, button, selectedEl };
    });
    providers.replaceChildren(...providerTabs.map(tab => tab.button));
  }

  function updateSelectionBadges() {
    const selectedSet = new Set(selected);
    const byGroup = new Map();
    for (const section of sections) {
      const count = section.cards.filter(item => selectedSet.has(item.model.id)).length;
      byGroup.set(section.group.key, count);
      const text = count > 0 ? t('setup.selectedCount', { count }) : '';
      if (section.selectedEl.textContent !== text) section.selectedEl.textContent = text;
      section.selectedEl.hidden = count === 0;
    }
    for (const tab of providerTabs) {
      const count = tab.key === 'all' ? selected.length : (byGroup.get(tab.key) ?? 0);
      const text = count > 0 ? t('setup.selectedCount', { count }) : '';
      if (tab.selectedEl.textContent !== text) tab.selectedEl.textContent = text;
      tab.selectedEl.hidden = count === 0;
    }
  }

  function filterCards() {
    const needle = filter.value.trim().toLowerCase();
    visible = [];
    for (const section of sections) {
      const matchesProvider = activeProvider === 'all' || section.group.key === activeProvider;
      let visibleInSection = 0;
      for (const item of section.cards) {
        const matchesSearch = !needle || item.search.includes(needle);
        const show = matchesProvider && matchesSearch;
        item.card.hidden = !show;
        if (show) {
          visible.push(item);
          visibleInSection += 1;
        }
      }
      section.element.hidden = visibleInSection === 0;
      const total = section.cards.length;
      const countText = needle
        ? `${visibleInSection} / ${total}`
        : tp('models.count', total);
      if (section.countEl.textContent !== countText) section.countEl.textContent = countText;
    }
    empty.hidden = !catalogue || visible.length > 0;
    all.disabled = locked || !visible.length || visible.every(item => item.checkbox.checked);
    clear.disabled = locked || !visible.length || visible.every(item => !item.checkbox.checked);
  }

  filter.oninput = () => {
    filterCards();
    callbacks.onFilterChange?.(filter.value);
  };
  filter.onkeydown = event => {
    if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) event.preventDefault();
  };
  all.onclick = () => callbacks.select([...new Set([...selected, ...visible.map(item => item.model.id)])]);
  clear.onclick = () => {
    const hidden = new Set(cards.filter(item => item.card.hidden).map(item => item.model.id));
    callbacks.select(selected.filter(id => hidden.has(id)));
  };

  const update = (models, selection, settings, disabled) => {
    const locale = getLocale();
    if (catalogue !== models || lastLocale !== locale) {
      catalogue = models;
      lastLocale = locale;
      commonLevels = [];
      const labels = new Map(models.map(model => [model.id, model.label ?? model.id]));
      cards = models.map(model => createCard(model, labels, callbacks));
      buildSections();
      renderProviderFilters();
    }
    selected = selection;
    locked = disabled;
    filter.disabled = locked;
    for (const tab of providerTabs) tab.button.disabled = locked;
    const comparison = reasoningComparison(models, selected, settings);
    for (const { card, checkbox, effort, efforts, mode, modes, temperature, maxTokens, status, model } of cards) {
      const checked = selected.includes(model.id);
      const values = modelSettings(settings, model.id);
      const reasoning = comparison.states.get(model.id);
      checkbox.checked = checked;
      checkbox.disabled = locked;
      card.classList.toggle('is-selected', checked);
      if (mode) {
        mode.value = modes.includes(values.mode) ? values.mode : '';
        mode.disabled = locked;
      }
      if (effort) {
        const value = values.effort ?? settings.effort;
        effort.value = efforts.includes(value) ? value : '';
        effort.disabled = locked;
      }
      const tempValue = values.temperature ?? settings.temperature;
      const tempText = Number.isFinite(tempValue) ? String(tempValue) : '';
      if (document.activeElement !== temperature && temperature.value !== tempText) temperature.value = tempText;
      temperature.disabled = locked;
      const tokenValue = values.maxTokens ?? settings.maxTokens;
      const tokenText = Number.isSafeInteger(tokenValue) ? String(tokenValue) : '';
      if (document.activeElement !== maxTokens && maxTokens.value !== tokenText) maxTokens.value = tokenText;
      maxTokens.disabled = locked;
      const state = reasoning?.status ?? '';
      if (status.textContent !== state) status.textContent = state;
      status.hidden = !state;
      card.classList.toggle('reasoning-mismatch', comparison.mixed && Boolean(reasoning?.level));
    }
    advisory.hidden = comparison.states.size < 2 || (!comparison.mixed && !comparison.unconfirmed);
    advisory.classList.toggle('reasoning-mismatch', comparison.mixed);
    const text = advisory.hidden ? '' : [
      comparison.mixed && t('models.reasoningDiffer'),
      comparison.unconfirmed && t('models.reasoningUnconfirmed'),
      t('models.canStillStart'),
    ].filter(Boolean).join(' ');
    if (message.textContent !== text) message.textContent = text;
    const matches = advisory.hidden || locked ? [] : comparison.common;
    if (matches.length !== commonLevels.length || matches.some((level, index) => level !== commonLevels[index])) {
      commonLevels = matches;
      actions.replaceChildren(...matches.map(level => {
        const button = element('button', '', t('models.matchEffort', { level: effortLabel(level) }));
        button.type = 'button';
        button.dataset.matchEffort = level;
        button.onclick = () => {
          for (const item of cards.filter(item => item.checkbox.checked && item.effort?.value !== level)) {
            if (typeof callbacks.setting === 'function') callbacks.setting(item.model.id, 'effort', level);
            else callbacks.effort?.(item.model.id, level);
          }
          visible.find(item => item.checkbox.checked && item.effort)?.effort.focus();
        };
        return button;
      }));
    }
    const label = t('setup.selectedCount', { count: selected.length });
    if (summary.textContent !== label) summary.textContent = label;
    updateSelectionBadges();
    filterCards();
  };

  update.setFilterState = ({ provider, query } = {}) => {
    if (provider !== undefined) {
      requestedProvider = provider || 'all';
      activeProvider = !sections.length || requestedProvider === 'all'
        || sections.some(section => section.group.key === requestedProvider)
        ? requestedProvider
        : 'all';
      syncProviderTabStates();
    }
    if (query !== undefined && filter.value !== query) {
      filter.value = query;
    }
    if (catalogue) filterCards();
  };

  update.getFilterState = () => ({ provider: activeProvider, query: filter.value });

  return update;
}
