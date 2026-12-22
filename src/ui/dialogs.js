import { element, icon, action, modelMark, renderAnswer, stateLabel } from './view.js';
import { downloadArtifact, finalProduct, openInNewTab, productArtifactSpec } from './product.js';
import { effortChoices, modeChoices, modeLabel, modelSelect, modelSetting, modelSettings } from './setup.js';
import { settingsFrom, ratingLabels } from './runs.js';

function getDialogNodes() {
  return {
    dialog: document.getElementById('dialog'),
    form: document.getElementById('dialogForm'),
    dismiss: document.getElementById('dismiss'),
  };
}

const initialNodes = typeof document !== 'undefined' ? getDialogNodes() : {};
initialNodes.dismiss?.addEventListener('click', () => initialNodes.dialog?.close());

function field(label, name, value, attributes = {}) {
  const { multiline = false, ...props } = attributes;
  const input = element(multiline ? 'textarea' : 'input');
  Object.assign(input, { name, value: value ?? '', ...props });
  return element('label', 'field', label, input);
}

function open(symbol, title, controls, saveLabel, onSave, afterSave) {
  const { dialog, form, dismiss } = getDialogNodes();
  dialog.classList.remove('blind-review-dialog');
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

function optionElement(label, value) {
  if (typeof Option === 'function') return new Option(label, value);
  const option = element('option', '', label);
  option.value = String(value);
  return option;
}

function candidateLabel(index) {
  return index < 26 ? `Response ${String.fromCharCode(65 + index)}` : `Response ${index + 1}`;
}

function seededShuffle(items, seedText) {
  const queue = [...items];
  let seed = 2166136261;
  const text = String(seedText ?? '');
  for (let i = 0; i < text.length; i += 1) {
    seed ^= text.charCodeAt(i);
    seed = Math.imul(seed, 16777619);
  }
  let state = seed >>> 0;
  const nextRand = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let index = queue.length - 1; index > 0; index -= 1) {
    const next = Math.floor(nextRand() * (index + 1));
    [queue[index], queue[next]] = [queue[next], queue[index]];
  }
  return queue;
}

function inertAnswer(output) {
  const answer = renderAnswer(output);
  for (const link of answer.querySelectorAll?.('a') ?? []) {
    link.replaceWith(document.createTextNode(link.textContent));
  }
  return answer;
}

function buildBlindStage(candidate, run, onViewChange, onClose) {
  const spec = productArtifactSpec(run, { output: candidate.answer.output });
  const hasHtml = Boolean(spec?.html);
  const hasSvg = Boolean(spec?.svg);
  const hasArtifact = hasHtml || hasSvg;
  const availableViews = hasHtml && hasSvg
    ? ['preview', 'poster', 'source']
    : (hasArtifact ? ['preview', 'source'] : ['text']);
  if (!availableViews.includes(candidate.view)) candidate.view = availableViews[0];

  const kindLabel = spec?.example
    ? 'Concept preview'
    : (hasHtml ? 'Interactive HTML' : (hasSvg ? 'SVG preview' : 'Text response'));
  const label = element('div', 'blind-review-stage-label',
    element('span', '', candidate.label),
    element('span', 'subtle', `· ${kindLabel}`));

  const actions = element('div', 'blind-review-stage-actions');
  if (hasHtml && hasSvg) {
    for (const [view, text] of [['preview', 'Preview'], ['poster', 'Poster'], ['source', 'Source']]) {
      const button = element('button', 'blind-review-view-toggle', text);
      button.type = 'button';
      button.setAttribute('aria-pressed', String(candidate.view === view));
      button.addEventListener('click', () => onViewChange(view));
      actions.append(button);
    }
  } else if (hasArtifact) {
    const showingSource = candidate.view === 'source';
    const toggle = element('button', 'blind-review-view-toggle', showingSource ? 'View preview' : 'View source');
    toggle.type = 'button';
    toggle.setAttribute('aria-pressed', String(showingSource));
    toggle.addEventListener('click', () => onViewChange(showingSource ? 'preview' : 'source'));
    actions.append(toggle);
  }
  if (hasArtifact && spec?.source) {
    actions.append(
      openInNewTab(null, null, spec.source, spec.mimeType),
      downloadArtifact(spec.source, spec.filename, spec.mimeType),
    );
  }
  const mobileClose = element('button', 'blind-review-stage-close', icon('cross'));
  mobileClose.type = 'button';
  mobileClose.setAttribute('aria-label', 'Close blind review');
  mobileClose.title = 'Close blind review';
  mobileClose.addEventListener('click', onClose);
  actions.append(mobileClose);

  const bar = element('header', 'blind-review-stage-bar', label, actions);
  const body = element('div', 'blind-review-stage-body');

  if (spec?.example) {
    const sample = finalProduct({ ...run, id: undefined }, { output: candidate.answer.output })
      ?? renderAnswer(candidate.answer.output);
    body.append(element('div', 'blind-review-stage-text', sample));
  } else if (hasHtml && candidate.view === 'preview') {
    const frame = element('iframe', 'blind-review-stage-frame');
    frame.title = `${candidate.label} interactive preview`;
    frame.setAttribute('sandbox', 'allow-scripts allow-downloads');
    frame.srcdoc = spec.html.toWellFormed();
    body.append(frame);
  } else if (hasSvg && (candidate.view === 'poster' || (!hasHtml && candidate.view === 'preview'))) {
    const image = element('img');
    image.alt = `${candidate.label} static preview`;
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(spec.svg.toWellFormed());
    image.addEventListener('error', () => onViewChange('source'));
    body.append(element('div', 'blind-review-stage-svg', image));
  } else if (hasArtifact && candidate.view === 'source') {
    body.append(element('div', 'blind-review-stage-source', inertAnswer(candidate.answer.output)));
  } else {
    body.append(element('div', 'blind-review-stage-text', renderAnswer(candidate.answer.output)));
  }

  const stage = element('section', 'blind-review-stage', bar, body);
  stage.setAttribute('aria-label', `${candidate.label} artefact preview`);
  return stage;
}

export function recordReview(answers, criteria, save, run, {
  shuffle = true,
  initialIndex = 0,
  initialView = 'preview',
  onCandidateChange,
  onViewChange,
  onClose,
} = {}) {
  if (!answers?.length) return null;
  const { dialog, form, dismiss } = getDialogNodes();
  const queue = shuffle
    ? (run?.id ? seededShuffle(answers, run.id) : seededShuffle(answers, String(Math.random())))
    : [...answers];
  const candidates = queue.map((answer, index) => ({
    answer,
    label: candidateLabel(index),
    saved: false,
    view: 'preview',
    ratings: Object.fromEntries(criteria.map(check => [check.id, ''])),
    notes: Object.fromEntries(criteria.map(check => [check.id, ''])),
    score: '',
    reason: '',
  }));
  let activeIndex = Math.max(0, Math.min(candidates.length - 1, Number.isInteger(initialIndex) ? initialIndex : 0));
  if (initialView && ['preview', 'poster', 'source'].includes(initialView)) {
    candidates[activeIndex].view = initialView;
  }
  let reviewer = '';
  let saving = false;
  let suppressCloseCallback = false;

  const workspace = document.querySelector('main');
  const announcement = document.getElementById('announcement');
  const restoreWorkspace = () => {
    if (dialog.open) return;
    const silent = suppressCloseCallback;
    suppressCloseCallback = false;
    dialog.classList.remove('blind-review-dialog');
    if (workspace) workspace.hidden = false;
    dialog.removeEventListener('close', restoreWorkspace);
    workspace?.querySelector('.answer-review button')?.focus();
    if (announcement) announcement.textContent = 'Blind review closed.';
    if (!silent) onClose?.();
  };
  dialog.addEventListener('close', restoreWorkspace);
  if (workspace) workspace.hidden = true;
  dialog.classList.add('blind-review-dialog');
  document.getElementById('dialogTitle')?.replaceChildren(icon('edit'), 'Blind review');

  const closeDialog = ({ silent = false } = {}) => {
    if (saving && !silent) return;
    suppressCloseCallback = silent;
    if (dialog.open) dialog.close();
  };

  function render() {
    const candidate = candidates[activeIndex];
    const savedCount = candidates.filter(item => item.saved).length;
    const hasAnotherUnsaved = candidates.some((item, index) => index !== activeIndex && !item.saved);

    const railClose = element('button', 'blind-review-close', icon('cross'));
    railClose.type = 'button';
    railClose.setAttribute('aria-label', 'Close blind review');
    railClose.title = 'Close blind review';
    railClose.disabled = saving;
    railClose.addEventListener('click', closeDialog);

    const railHeader = element('header', 'blind-review-rail-header',
      element('div', 'blind-review-title-group',
        icon('edit'),
        element('h2', '', 'Blind review'),
        element('span', 'blind-review-progress', `${savedCount} / ${candidates.length} saved`)),
      railClose);

    const candidateTabs = element('div', 'blind-review-candidates');
    candidateTabs.setAttribute('role', 'tablist');
    candidateTabs.setAttribute('aria-label', 'Blind responses');
    for (const [index, item] of candidates.entries()) {
      const tab = element('button', 'blind-review-candidate',
        element('span', '', item.label),
        item.saved && element('span', 'blind-review-candidate-status', icon('check')));
      tab.type = 'button';
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(index === activeIndex));
      tab.dataset.candidateIndex = String(index);
      if (index === activeIndex) tab.classList.add('is-active');
      if (item.saved) tab.classList.add('is-saved');
      tab.disabled = saving;
      tab.addEventListener('click', () => {
        if (saving || index === activeIndex) return;
        activeIndex = index;
        render();
        onCandidateChange?.(activeIndex + 1, candidates[activeIndex].view);
      });
      candidateTabs.append(tab);
    }

    const ratingInputs = new Map();
    const noteInputs = new Map();
    const bodyControls = [
      element('p', 'subtle blind-review-guide',
        criteria.length ? 'Rate each criterion from 1 (poor) to 5 (excellent).' : 'Rate the answer from 0 to 100.'),
    ];

    let scoreInput = null;
    if (criteria.length) {
      const list = element('div', 'blind-review-criteria');
      for (const check of criteria) {
        const select = element('select');
        select.name = `rating:${check.id}`;
        select.required = true;
        select.append(optionElement('Select a rating', ''), ...[1, 2, 3, 4, 5].map(value =>
          optionElement(`${value} · ${ratingLabels[value - 1]}`, value)));
        select.value = candidate.ratings[check.id] ?? '';
        select.addEventListener('change', () => { candidate.ratings[check.id] = select.value; });
        ratingInputs.set(check.id, select);

        const rating = element('label', 'field rating-field', check.label ?? check.id, select);
        rating.title = check.description ?? '';

        const noteField = field(`${check.label ?? check.id} note`, `note:${check.id}`, candidate.notes[check.id] ?? '', {
          multiline: true, rows: 2, placeholder: 'Optional note',
        });
        noteField.classList.add('criterion-note');
        const noteTextarea = noteField.querySelector('textarea');
        noteTextarea.addEventListener('input', () => { candidate.notes[check.id] = noteTextarea.value; });
        noteInputs.set(check.id, noteTextarea);

        list.append(element('div', 'criterion-review',
          rating,
          check.description && element('p', 'subtle criterion-description', check.description),
          noteField));
      }
      bodyControls.push(list);
    } else {
      const scoreField = field('Score out of 100', 'score', candidate.score, {
        type: 'number', min: '0', max: '100', step: 'any', required: true,
      });
      scoreInput = scoreField.querySelector('input');
      scoreInput.addEventListener('input', () => { candidate.score = scoreInput.value; });
      bodyControls.push(scoreField);
    }

    const reviewerField = field('Reviewer', 'reviewer', reviewer, {
      required: true, autocomplete: 'off', placeholder: 'Name or alias',
    });
    const reviewerInput = reviewerField.querySelector('input');
    reviewerInput.addEventListener('input', () => { reviewer = reviewerInput.value; });

    const reasonField = field(criteria.length ? 'Overall note (optional)' : 'Reason', 'reason', candidate.reason, {
      required: !criteria.length, multiline: true, rows: 2,
    });
    const reasonInput = reasonField.querySelector('textarea');
    reasonInput.addEventListener('input', () => { candidate.reason = reasonInput.value; });

    bodyControls.push(reviewerField, reasonField);
    const railBody = element('div', 'blind-review-rail-body', ...bodyControls);

    const error = element('p', 'dialog-error');
    error.setAttribute('role', 'alert');
    const cancel = action('Close', 'cross', closeDialog);
    cancel.disabled = saving;
    const submit = element('button', 'primary', icon('check'), hasAnotherUnsaved ? 'Save and continue' : 'Save review');
    submit.type = 'submit';
    submit.disabled = saving;
    const railFooter = element('footer', 'blind-review-rail-footer',
      error,
      element('div', 'blind-review-footer-actions', cancel, submit));

    const rail = element('aside', 'blind-review-rail', railHeader, candidateTabs, railBody, railFooter);
    rail.setAttribute('aria-label', 'Blind review form');

    const stage = buildBlindStage(candidate, run, nextView => {
      if (candidate.view === nextView) return;
      candidate.view = nextView;
      render();
      onViewChange?.(candidate.view, activeIndex + 1);
    }, () => closeDialog());

    const shell = element('div', 'blind-review-shell', rail, stage);
    form.replaceChildren(shell);

    form.onsubmit = async event => {
      event.preventDefault();
      if (saving) return;
      error.textContent = '';
      reviewer = String(reviewerInput.value ?? '').trim();
      candidate.reason = String(reasonInput.value ?? '');
      const reason = candidate.reason.trim();
      if (!reviewer || (!criteria.length && !reason)) {
        error.textContent = criteria.length ? 'Enter a reviewer.' : 'Enter a reviewer and a reason.';
        return;
      }
      const input = { modelId: candidate.answer.modelId, reviewer, ...(reason && { reason }) };
      if (criteria.length) {
        const ratings = {};
        const notes = {};
        for (const { id } of criteria) {
          const rawRating = ratingInputs.get(id)?.value ?? candidate.ratings[id];
          candidate.ratings[id] = rawRating;
          ratings[id] = Number(rawRating);
          const rawNote = String(noteInputs.get(id)?.value ?? candidate.notes[id] ?? '');
          candidate.notes[id] = rawNote;
          if (rawNote.trim()) notes[id] = rawNote.trim();
        }
        if (Object.values(ratings).some(value => !Number.isInteger(value) || value < 1 || value > 5)) {
          error.textContent = 'Rate every criterion from 1 to 5.';
          return;
        }
        input.ratings = ratings;
        if (Object.keys(notes).length) input.notes = notes;
        input.blind = true;
      } else {
        candidate.score = String(scoreInput?.value ?? candidate.score ?? '');
        const numericScore = Number(candidate.score);
        if (!Number.isFinite(numericScore) || numericScore < 0 || numericScore > 100) {
          error.textContent = 'Enter a score from 0 to 100.';
          return;
        }
        input.score = numericScore;
      }

      saving = true;
      submit.disabled = railClose.disabled = cancel.disabled = true;
      if (dismiss) dismiss.disabled = true;
      dialog.oncancel = cancelEvent => cancelEvent.preventDefault();
      try {
        await save(input);
        candidate.saved = true;
        let nextIndex = -1;
        for (let offset = 1; offset <= candidates.length; offset++) {
          const probe = (activeIndex + offset) % candidates.length;
          if (!candidates[probe].saved) {
            nextIndex = probe;
            break;
          }
        }
        saving = false;
        dialog.oncancel = null;
        if (dismiss) dismiss.disabled = false;
        if (nextIndex >= 0) {
          activeIndex = nextIndex;
          render();
          onCandidateChange?.(activeIndex + 1, candidates[activeIndex].view);
          if (announcement) announcement.textContent = `Saved ${candidate.label}. Now reviewing ${candidates[nextIndex].label}.`;
        } else {
          dialog.close();
        }
      } catch (failure) {
        saving = false;
        submit.disabled = railClose.disabled = cancel.disabled = false;
        if (dismiss) dismiss.disabled = false;
        dialog.oncancel = null;
        error.textContent = failure.message;
      }
    };
  }

  render();
  dialog.showModal();
  dialog.scrollTop = 0;

  return {
    runId: run?.id ?? null,
    count: candidates.length,
    getState: () => ({ slot: activeIndex + 1, view: candidates[activeIndex].view }),
    setState: ({ slot, view } = {}) => {
      if (saving) return;
      let changed = false;
      if (Number.isInteger(slot) && slot >= 1) {
        const nextIndex = Math.max(0, Math.min(candidates.length - 1, slot - 1));
        if (nextIndex !== activeIndex) {
          activeIndex = nextIndex;
          changed = true;
        }
      }
      if (view && ['preview', 'poster', 'source'].includes(view) && candidates[activeIndex].view !== view) {
        candidates[activeIndex].view = view;
        changed = true;
      }
      if (changed) render();
    },
    close: closeDialog,
    isOpen: () => Boolean(dialog.open && dialog.classList.contains('blind-review-dialog')),
  };
}

export async function browseHistory(live, load, select, { onClose } = {}) {
  const { dialog, form } = getDialogNodes();
  const list = element('div', 'options', element('p', 'subtle', 'Loading runs…'));
  const description = live ? 'Previous runs and reviews' : 'Simulated runs saved in this browser';
  let suppressCloseCallback = false;
  let selectedRun = false;
  const handleClose = () => {
    dialog.removeEventListener('close', handleClose);
    const silent = suppressCloseCallback;
    const selected = selectedRun;
    suppressCloseCallback = false;
    selectedRun = false;
    if (!silent) onClose?.({ selected });
  };
  dialog.addEventListener('close', handleClose);
  open('history', 'Run history', [element('p', 'subtle', description), list]);
  const controller = {
    close: ({ silent = false } = {}) => {
      suppressCloseCallback = silent;
      if (dialog.open) dialog.close();
    },
    isOpen: () => Boolean(dialog.open && list.isConnected),
  };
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
            selectedRun = true;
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
  return controller;
}
