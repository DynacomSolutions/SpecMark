import { duration, isActive } from './runs.js';
import { t, tp } from './i18n.js';

export function pendingQuestions(run) {
  return isActive(run) ? run.pendingQuestions ?? [] : [];
}

export function waitingForLane(run, lane) {
  return isActive(lane) && pendingQuestions(run).some(question => question.blocking === true && question.laneId != null
    && (question.laneId === lane.id || question.laneId === lane.modelId));
}

export function waitingForRun(run) {
  const activeLanes = run?.lanes?.filter(isActive) ?? [];
  return Boolean(activeLanes.length && activeLanes.every(lane => waitingForLane(run, lane)));
}

// Describe recorded progress without inferring provider state from missing events.
export function workStatus(run) {
  if (!run) return '';
  if (waitingForRun(run)) return t('question.status.stalled');
  if (run.lanes?.some(lane => waitingForLane(run, lane))) return t('question.status.continued');
  if (!isActive(run) && Number.isFinite(run.humanWaitMs) && run.humanWaitMs > 0) {
    return Number.isFinite(run.activeMs) && run.activeMs > 0
      ? t('question.status.continuedClosed') : t('question.status.stalledClosed');
  }
  if (!isActive(run) && Number.isFinite(run.activeMs)) return t('question.status.closed');
  return '';
}

export function timingText(record) {
  return [
    Number.isFinite(record?.elapsedMs) && t('question.elapsed', { duration: duration(record.elapsedMs) }),
    Number.isFinite(record?.activeMs) && t('question.active', { duration: duration(record.activeMs) }),
    Number.isFinite(record?.humanWaitMs) && t('question.userWait', { duration: duration(record.humanWaitMs) }),
  ].filter(Boolean).join(' · ');
}

export function questionContext({ scope, step, blocking }) {
  const labels = {
    main: t('question.scope.main'),
    subagent: t('question.scope.subagent'),
    lane: t('question.scope.lane'),
    run: t('question.scope.run'),
  };
  return [
    scope && (Object.hasOwn(labels, scope) ? labels[scope] : scope),
    step != null && t('question.step', { step }),
    blocking === true ? t('question.waitingForAnswer') : blocking === false ? t('question.canContinue') : null,
  ].filter(Boolean).join(' · ');
}

export function answerDraft() {
  return { text: '', busy: false, sent: false, error: '' };
}

// A failed submission keeps the same draft available for another attempt.
export async function submitAnswer(draft, send) {
  if (draft.busy || draft.sent || !draft.text.trim()) return false;
  draft.busy = true;
  draft.error = '';
  try {
    await send(draft.text.trim());
    draft.sent = true;
    draft.text = '';
  } catch (error) {
    draft.error = error instanceof Error && error.message
      ? error.message : t('question.sendError');
  } finally {
    draft.busy = false;
  }
  return draft.sent;
}

export function questionEditor(element) {
  let runId;
  const drafts = new Map();

  function sync(run) {
    if (run?.id !== runId) {
      drafts.clear();
      runId = run?.id;
    }
    const ids = new Set(pendingQuestions(run).map(question => question.id));
    for (const id of drafts.keys()) {
      if (!ids.has(id)) drafts.delete(id);
    }
  }

  function form(question, send, disabled = false) {
    const draft = drafts.get(question.id) ?? answerDraft();
    drafts.set(question.id, draft);
    const field = element('textarea', '');
    field.name = 'answer';
    field.rows = 3;
    field.required = true;
    field.autocomplete = 'off';
    field.value = draft.text;
    const button = element('button', 'primary', t('question.sendAnswer'));
    button.type = 'submit';
    const status = element('p', 'question-status subtle');
    status.setAttribute('role', 'status');
    const label = element('label', '', element('span', '', t('question.yourAnswer')), field);
    const node = element('form', 'question-answer', label, element('div', 'question-actions', button, status));
    node.dataset.question = question.id;

    draft.update = () => {
      if (draft.sent) field.value = draft.text;
      field.readOnly = disabled || draft.busy || draft.sent;
      button.disabled = field.readOnly || !field.value.trim();
      status.textContent = draft.sent ? t('question.sentChecking')
        : draft.busy ? t('question.sending') : draft.error;
      status.hidden = !status.textContent;
    };
    field.addEventListener('input', () => {
      draft.text = field.value;
      draft.error = '';
      draft.update();
    });
    node.addEventListener('submit', async event => {
      event.preventDefault();
      if (button.disabled) return;
      const sending = submitAnswer(draft, answer => send(question.id, answer));
      draft.update();
      await sending;
      draft.update();
    });
    draft.update();
    return node;
  }

  function capture(root) {
    const active = root.ownerDocument.activeElement;
    if (!root.contains(active)) return null;
    const form = active.closest('.question-answer');
    const id = form?.dataset.question;
    if (id === undefined) return null;
    const field = form.querySelector('textarea');
    return { id, button: active !== field, start: field.selectionStart, end: field.selectionEnd,
      direction: field.selectionDirection, scrollTop: field.scrollTop };
  }

  function restore(root, focus) {
    if (!focus) return;
    const node = [...root.querySelectorAll('.question-answer')].find(form => form.dataset.question === focus.id);
    if (!node) return;
    const field = node.querySelector('textarea');
    const button = node.querySelector('button');
    (focus.button && !button.disabled ? button : field).focus({ preventScroll: true });
    field.setSelectionRange(focus.start, focus.end, focus.direction);
    field.scrollTop = focus.scrollTop;
  }

  return { sync, form, capture, restore };
}

export function waitingIndicator(button, root) {
  let runId;
  let lastId;
  button.addEventListener('click', () => {
    const forms = [...root.querySelectorAll('.question-answer')];
    const index = forms.findIndex(form => form.dataset.question === lastId);
    const form = forms[index + 1] ?? forms[0];
    if (!form) return;
    lastId = form.dataset.question;
    form.querySelector('textarea').focus({ preventScroll: true });
    form.scrollIntoView({ block: 'nearest', inline: 'center' });
  });
  return run => {
    if (run?.id !== runId) {
      runId = run?.id;
      lastId = undefined;
    }
    const count = pendingQuestions(run).length;
    button.hidden = !count;
    const text = tp('question.waiting', count);
    if (button.textContent !== text) button.textContent = text;
  };
}
