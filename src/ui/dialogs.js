import { element, icon, action, modelMark, renderAnswer, stateLabel } from './view.js';
import { finalProduct } from './product.js';
import { effortChoices, modeChoices, modeLabel, modelSelect, modelSetting, modelSettings } from './setup.js';
import { settingsFrom, ratingLabels } from './runs.js';

const dialog = document.getElementById('dialog');
const form = document.getElementById('dialogForm');
const dismiss = document.getElementById('dismiss');
dismiss.addEventListener('click', () => dialog.close());

function field(label, name, value, attributes = {}) {
  const { multiline = false, ...props } = attributes;
  const input = element(multiline ? 'textarea' : 'input');
  Object.assign(input, { name, value: value ?? '', ...props });
  return element('label', 'field', label, input);
}

function open(symbol, title, controls, saveLabel, onSave, afterSave) {
  document.getElementById('dialogTitle').replaceChildren(icon(symbol), title);
  const error = element('p', 'dialog-error');
  error.setAttribute('role', 'alert');
  const submit = element('button', 'primary', icon('check'), saveLabel);
  submit.type = 'submit';
  form.replaceChildren(...controls, error);
  if (saveLabel) {
    const cancel = action('Cancel', 'cross', () => dialog.close());
    form.append(element('footer', '', cancel, submit));
  }
  form.onsubmit = async event => {
    event.preventDefault();
    if (!onSave || submit.disabled) return;
    error.textContent = '';
    submit.disabled = dismiss.disabled = true;
    dialog.oncancel = event => event.preventDefault();
    try {
      await onSave(new FormData(form));
      dialog.close();
      afterSave?.();
    } catch (reason) {
      error.textContent = reason.message;
    } finally {
      submit.disabled = dismiss.disabled = false;
      dialog.oncancel = null;
    }
  };
  dialog.showModal();
  dialog.scrollTop = 0;
  return submit;
}

export function changeSettings(live, settings, speed, model, apply) {
  const defaults = { placeholder: 'Provider default' };
  const numericFields = [
    ['Temperature', 'temperature', '0', 'any'],
    ['Maximum output tokens', 'maxTokens', '1', '1'],
    ['Route deadline (ms)', 'deadlineMs', '1', '1'],
    ['Request timeout (ms)', 'timeoutMs', '1', '1'],
    ['Route spend stop (USD)', 'maxCostUsd', '0', 'any'],
  ];
  if (!model) {
    const controls = [field('Playback speed (×)', 'speed', speed, { type: 'number', step: 'any', required: true })];
    open('manage', 'Replay settings', controls, 'Apply', data => {
      const factor = Number(data.get('speed'));
      if (!Number.isFinite(factor) || factor <= 0) throw new Error('Enter a positive playback speed.');
      apply(settings, factor);
    });
    return;
  }
  const overrides = modelSettings(settings, model.id);
  const values = { ...settings, ...overrides };
  const efforts = effortChoices(model);
  const modes = modeChoices(model);
  const controls = [];
  if (!live) controls.push(element('p', 'subtle', 'Replay saves model settings with the simulated results.'));
  const group = element('fieldset', 'model-settings', element('legend', '', modelMark(model), model.label ?? model.id));
  for (const [label, name, min, step] of numericFields) {
    group.append(field(label, name, values[name], { ...defaults, type: 'number', min, step }));
  }
  if (modes.length) {
    const mode = modelSelect('mode', modes, 'Provider default', modeLabel);
    mode.value = modes.includes(overrides.mode) ? overrides.mode : '';
    group.append(element('label', 'field', 'Mode', mode));
  }
  if (efforts.length) {
    const effort = modelSelect('effort', efforts, 'Provider default');
    effort.value = efforts.includes(values.effort) ? values.effort : '';
    group.append(element('label', 'field', 'Reasoning effort', effort));
  }
  group.append(element('p', 'model-settings-help subtle', 'The spend stop checks known cost between requests. A single request may exceed it.'));
  controls.push(group);
  open('manage', 'Model settings', controls, 'Apply', data => {
    const parsed = settingsFrom(data);
    const fields = numericFields.map(([, name]) => name);
    if (modes.length) fields.push('mode');
    if (efforts.length) fields.push('effort');
    if (!modes.includes(parsed.mode)) delete parsed.mode;
    if (!efforts.includes(parsed.effort)) delete parsed.effort;
    const next = fields.reduce((result, name) => {
      const value = parsed[name];
      const inherited = name === 'mode' ? undefined : settings[name];
      if (!Object.hasOwn(overrides, name) && value === inherited) return result;
      return modelSetting(result, model.id, name, value);
    }, settings);
    apply(next, speed);
  });
}

export function recordReview(answers, criteria, save, run) {
  const queue = [...answers];
  for (let index = queue.length - 1; index > 0; index--) {
    const next = Math.floor(Math.random() * (index + 1));
    [queue[index], queue[next]] = [queue[next], queue[index]];
  }
  let reviewer = '';
  const workspace = document.querySelector('main');
  const announcement = document.getElementById('announcement');
  const restoreWorkspace = () => {
    if (dialog.open) return;
    workspace.hidden = false;
    dialog.removeEventListener('close', restoreWorkspace);
    workspace.querySelector('.answer-review button')?.focus();
    announcement.textContent = 'Blind review closed.';
  };
  dialog.addEventListener('close', restoreWorkspace);
  workspace.hidden = true;

  function showNext() {
    const answer = queue.shift();
    if (!answer) return;
    const ratings = criteria.map(check => {
      const input = element('select');
      input.name = `rating:${check.id}`;
      input.required = true;
      input.append(new Option('Select a rating', ''), ...[1, 2, 3, 4, 5].map(value =>
        new Option(`${value} · ${ratingLabels[value - 1]}`, value)));
      const rating = element('label', 'field rating-field', check.label ?? check.id, input);
      rating.title = check.description ?? '';
      const note = field(`${check.label ?? check.id} note`, `note:${check.id}`, '', {
        multiline: true, rows: 2, placeholder: 'Optional note',
      });
      note.classList.add('criterion-note');
      return element('div', 'criterion-review', rating, note,
        check.description && element('p', 'subtle criterion-description', check.description));
    });
    const controls = [
      finalProduct(run, { output: answer.output, modelId: answer.modelId }) ?? renderAnswer(answer.output),
      element('p', 'subtle', criteria.length ? 'Rate each criterion from 1 (poor) to 5 (excellent).' : 'Rate the answer from 0 to 100.'),
      ...(ratings.length ? ratings : [
        field('Score out of 100', 'score', '', { type: 'number', min: '0', max: '100', step: 'any', required: true }),
      ]),
      field('Reviewer', 'reviewer', reviewer, { required: true, autocomplete: 'off', placeholder: 'Name or alias' }),
      field(criteria.length ? 'Overall note (optional)' : 'Reason', 'reason', '', { required: !criteria.length, multiline: true, rows: 2 }),
    ];
    open('edit', 'Blind review', controls, queue.length ? 'Save and continue' : 'Save review', async data => {
      reviewer = data.get('reviewer').trim();
      const reason = data.get('reason').trim();
      if (!reviewer || (!criteria.length && !reason)) throw new Error(criteria.length
        ? 'Enter a reviewer.' : 'Enter a reviewer and a reason.');
      const input = { modelId: answer.modelId, reviewer, ...(reason && { reason }) };
      if (criteria.length) {
        input.ratings = Object.fromEntries(criteria.map(({ id }) => [id, Number(data.get(`rating:${id}`))]));
        const notes = Object.fromEntries(criteria.map(({ id }) => [id, data.get(`note:${id}`).trim()])
          .filter(([, note]) => note));
        if (Object.keys(notes).length) input.notes = notes;
        if (Object.values(input.ratings).some(value => !Number.isInteger(value) || value < 1 || value > 5)) {
          throw new Error('Rate every criterion from 1 to 5.');
        }
        input.blind = true;
      } else input.score = Number(data.get('score'));
      await save(input);
    }, showNext);
  }

  showNext();
}

export async function browseHistory(live, load, select) {
  const list = element('div', 'options', element('p', 'subtle', 'Loading runs…'));
  const description = live ? 'Previous runs and reviews' : 'Simulated runs saved in this browser';
  open('history', 'Run history', [element('p', 'subtle', description), list]);
  try {
    const runs = await load();
    list.replaceChildren();
    if (!runs.length) list.append(element('p', 'empty', live ? 'No runs yet.' : 'Replay an example to save it here.'));
    for (const run of runs) {
      const { title, id, version } = run.scenario;
      const created = new Date(run.createdAt).toLocaleString();
      const count = run.modelIds.length;
      const date = element('small', '', `${created} · ${count} model${count === 1 ? '' : 's'} · v${version}`);
      const titleBlock = element('span', '', element('strong', '', title ?? id), date);
      const item = element('button', 'history-row', icon('history'), titleBlock, stateLabel(run.status));
      item.type = 'button';
      item.onclick = async () => {
        if (list.inert) return;
        list.inert = true;
        try {
          const show = await select(run);
          if (dialog.open && list.isConnected) {
            show();
            dialog.close();
          }
        } catch (error) {
          if (list.isConnected) form.querySelector('.dialog-error').textContent = error.message;
        } finally {
          list.inert = false;
        }
      };
      list.append(item);
    }
  } catch (error) {
    list.replaceChildren(element('p', 'empty', `Could not load history. ${error.message}`));
  }
}
