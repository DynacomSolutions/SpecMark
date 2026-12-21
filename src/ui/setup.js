import { action, element, modelMark } from './view.js';

export function effortChoices(model) {
  return (model.efforts ?? []).filter(value => typeof value === 'string' && value.trim()
    && !/^ultra[\s_-]*code$/i.test(value.trim()));
}

export function modeChoices(model) {
  return Array.isArray(model.modes) ? model.modes.filter(value => typeof value === 'string' && value.trim()) : [];
}

import { modeLabel } from './runs.js';
export { modeLabel };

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

function createRow(model, labels, callbacks) {
  const name = model.label ?? model.id;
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
  const advanced = action(`Advanced settings for ${name}`, 'manage', () => callbacks.advanced(model), true);
  advanced.classList.add('settings-button');
  advanced.setAttribute('aria-haspopup', 'dialog');
  advanced.title = `Settings for ${name}`;
  const controls = element('div', 'setup-model-controls');
  const modes = modeChoices(model);
  let mode;
  if (modes.length) {
    mode = modelSelect('mode', modes, 'Default mode', modeLabel);
    mode.setAttribute('aria-label', `Mode for ${name}`);
    mode.onchange = () => callbacks.mode(model.id, mode.value);
    controls.append(mode);
  }
  const efforts = effortChoices(model);
  let effort;
  if (efforts.length) {
    effort = modelSelect('effort', efforts, 'Default effort');
    effort.setAttribute('aria-label', `Reasoning effort for ${name}`);
    effort.onchange = () => callbacks.effort(model.id, effort.value);
    controls.append(effort);
  }
  controls.append(advanced);
  const status = element('small', 'setup-reasoning-state');
  status.hidden = true;
  const row = element('li', 'setup-model-row', label, controls, status);
  row.dataset.modelId = model.id;
  return { row, checkbox, effort, efforts, mode, modes, advanced, status, model,
    search: `${name} ${model.id} ${subtitle}`.toLowerCase() };
}

export function setupModelPicker({ list, filter, all, clear, empty, summary }, callbacks) {
  let catalogue;
  let rows = [];
  let selected = [];
  let locked = true;
  let visible = [];
  let commonLevels = [];
  const message = element('p');
  message.setAttribute('role', 'status');
  const actions = element('div', 'setup-reasoning-actions');
  const advisory = element('div', 'setup-reasoning-advisory', message, actions);
  advisory.id = 'modelReasoningAdvisory';
  advisory.hidden = true;
  list.before(advisory);

  function filterRows() {
    const needle = filter.value.trim().toLowerCase();
    visible = rows.filter(item => {
      item.row.hidden = !item.search.includes(needle);
      return !item.row.hidden;
    });
    empty.hidden = !catalogue || visible.length > 0;
    all.disabled = locked || visible.every(item => item.checkbox.checked);
    clear.disabled = locked || visible.every(item => !item.checkbox.checked);
  }

  filter.oninput = filterRows;
  filter.onkeydown = event => {
    if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) event.preventDefault();
  };
  all.onclick = () => callbacks.select([...new Set([...selected, ...visible.map(item => item.model.id)])]);
  clear.onclick = () => {
    const hidden = new Set(rows.filter(item => item.row.hidden).map(item => item.model.id));
    callbacks.select(selected.filter(id => hidden.has(id)));
  };

  return (models, selection, settings, disabled) => {
    if (catalogue !== models) {
      catalogue = models;
      const labels = new Map(models.map(model => [model.id, model.label ?? model.id]));
      rows = models.map(model => createRow(model, labels, callbacks));
      list.replaceChildren(...rows.map(item => item.row));
    }
    selected = selection;
    locked = disabled;
    filter.disabled = locked;
    const comparison = reasoningComparison(models, selected, settings);
    for (const { row, checkbox, effort, efforts, mode, modes, advanced, status, model } of rows) {
      const checked = selected.includes(model.id);
      const values = modelSettings(settings, model.id);
      const reasoning = comparison.states.get(model.id);
      checkbox.checked = checked;
      checkbox.disabled = locked;
      if (mode) {
        mode.value = modes.includes(values.mode) ? values.mode : '';
        mode.disabled = locked || !checked;
      }
      if (effort) {
        const value = values.effort ?? settings.effort;
        effort.value = efforts.includes(value) ? value : '';
        effort.disabled = locked || !checked;
      }
      advanced.disabled = locked || !checked;
      const state = reasoning?.status ? `${reasoning.status} · unconfirmed` : '';
      if (status.textContent !== state) status.textContent = state;
      status.hidden = !state;
      row.classList.toggle('reasoning-mismatch', comparison.mixed && Boolean(reasoning?.level));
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
        const button = element('button', '', `Match ${level}`);
        button.type = 'button';
        button.dataset.matchEffort = level;
        button.onclick = () => {
          for (const item of rows.filter(item => item.checkbox.checked && item.effort?.value !== level)) {
            callbacks.effort(item.model.id, level);
          }
          visible.find(item => item.checkbox.checked && item.effort)?.effort.focus();
        };
        return button;
      }));
    }
    const label = `${selected.length} selected`;
    if (summary.textContent !== label) summary.textContent = label;
    filterRows();
  };
}
