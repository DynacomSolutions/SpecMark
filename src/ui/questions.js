import { duration, isActive } from './runs.js';

export function pendingQuestions(run) {
  return isActive(run) ? run.pendingQuestions ?? [] : [];
}

export function waitingForRun(run) {
  const blocked = new Set(pendingQuestions(run).filter(question => question.blocking).map(question => question.laneId));
  const activeLanes = run?.lanes?.filter(isActive) ?? [];
  return Boolean(activeLanes.length && activeLanes.every(lane => blocked.has(lane.id ?? lane.modelId)));
}

// Describe recorded progress without inferring provider state from missing events.
export function workStatus(run) {
  if (!run) return '';
  const activeLanes = run.lanes?.filter(isActive) ?? [];
  const blocked = new Set(pendingQuestions(run).filter(question => question.blocking)
    .map(question => question.laneId));
  if (activeLanes.length && activeLanes.every(lane => blocked.has(lane.id ?? lane.modelId))) {
    return 'Whole run stalled while waiting for an answer.';
  }
  if (activeLanes.length && blocked.size) return 'Work continued while another lane waited for an answer.';
  if (!isActive(run) && Number.isFinite(run.humanWaitMs) && run.humanWaitMs > 0) {
    return Number.isFinite(run.activeMs) && run.activeMs > 0
      ? 'Work continued before the run closed.' : 'Whole run stalled before it closed.';
  }
  if (!isActive(run) && Number.isFinite(run.activeMs)) return 'Run closed after recorded work.';
  return '';
}

export function timingText(record) {
  return [
    Number.isFinite(record?.elapsedMs) && `Elapsed ${duration(record.elapsedMs)}`,
    Number.isFinite(record?.activeMs) && `Active ${duration(record.activeMs)}`,
    Number.isFinite(record?.humanWaitMs) && `User wait ${duration(record.humanWaitMs)}`,
  ].filter(Boolean).join(' · ');
}

export function questionContext({ scope, step, blocking }) {
  const labels = { main: 'Main task', subagent: 'Sub-agent', lane: 'This lane', run: 'Whole run' };
  return [
    scope && (Object.hasOwn(labels, scope) ? labels[scope] : scope),
    step != null && `Step ${step}`,
    blocking === true ? 'Waiting for an answer' : blocking === false ? 'Can continue without an answer' : null,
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
      ? error.message : 'Could not send the answer. Try again.';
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
    const button = element('button', 'primary', 'Send answer');
    button.type = 'submit';
    const status = element('p', 'question-status subtle');
    status.setAttribute('role', 'status');
    const label = element('label', '', element('span', '', 'Your answer'), field);
    const node = element('form', 'question-answer', label, element('div', 'question-actions', button, status));
    node.dataset.question = question.id;

    draft.update = () => {
      if (draft.sent) field.value = draft.text;
      field.readOnly = disabled || draft.busy || draft.sent;
      button.disabled = field.readOnly || !field.value.trim();
      status.textContent = draft.sent ? 'Answer sent. Checking run status…'
        : draft.busy ? 'Sending answer…' : draft.error;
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
    const text = count === 1 ? '1 question waiting' : `${count} questions waiting`;
    if (button.textContent !== text) button.textContent = text;
  };
}
