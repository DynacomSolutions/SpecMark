import {
  checkSummary, duration, firstPassClean, formatNumber, isActive, laneScore, money,
  costText, rankedLanes, resourceRows, runTotals, sumIfKnown, timeline, wallMs,
} from './runs.js';
import { providerLogo } from './logos.js';
import { questionContext, timingText } from './questions.js';
import { renderRichAnswer as renderAnswer } from './rich-output.js';
import { finalProduct } from './product.js';

export { renderAnswer };

export function laneNavigation(lanes) {
  const overflow = lanes.scrollWidth - lanes.clientWidth;
  const starts = [...lanes.children].filter(panel => panel.classList.contains('lane'))
    .map(panel => panel.getBoundingClientRect().left);
  const stops = [...new Set(starts.map(start => Math.min(overflow, start - starts[0])))];
  const current = stops.reduce((closest, stop, index) =>
    Math.abs(stop - lanes.scrollLeft) < Math.abs(stops[closest] - lanes.scrollLeft) ? index : closest, 0);
  return { previous: stops[current - 1], next: stops[current + 1] };
}

export function element(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children.filter(child => child !== null && child !== undefined && child !== false));
  return node;
}

export function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const use = document.createElementNS(ns, 'use');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', `#icon-${name}`);
  svg.append(use);
  return svg;
}

export function action(label, symbol, onClick, iconOnly = false) {
  const button = element('button', '', icon(symbol), element('span', iconOnly ? 'sr-only' : '', label));
  button.type = 'button';
  button.title = label;
  button.addEventListener('click', onClick);
  return button;
}

export function modelMark(model) {
  return providerLogo(model) ?? icon(model.steps?.length ? 'branch' : 'model');
}

function modelName(model) {
  return element('span', 'model-name', modelMark(model), element('span', '', model.label ?? model.id));
}

const states = {
  completed: ['event', 'Complete'], cancelled: ['stop', 'Cancelled'], partial: ['error', 'Partial'],
  running: ['activity', 'Running'], queued: ['clock', 'Queued'], failed: ['error', 'Failed'],
};

export function stateLabel(status) {
  const [symbol, label] = states[status] ?? ['clock', 'Ready'];
  return element('span', 'state', icon(symbol), label);
}

function disclosure(symbol, title, trailing) {
  const summary = element('summary', '', icon(symbol), element('span', '', title), icon('chevron'), trailing);
  return element('details', '', summary);
}

function metric(symbol, value, legend) {
  const cell = element('span', 'metric', icon(symbol), value);
  cell.title = legend;
  cell.setAttribute('aria-label', `${legend}, ${value}`);
  return cell;
}

function buildActivity(activity, run, editor, answer, busy) {
  const thread = element('div', 'chat-activity');
  const routine = item => item.type.startsWith('tool.') || item.type === 'reasoning.summary'
    || item.type.startsWith('lane.') || item.type === 'agent.started';
  for (let index = 0; index < activity.length; index += 1) {
    const item = activity[index];
    if (item.type.startsWith('question.')) {
      const title = item.title;
      const context = item.type === 'question.asked' && [
        questionContext({ ...item, blocking: item.question ? item.blocking : undefined }),
        !item.reused && (item.runBlocked === true ? 'Whole run blocked at this question'
          : !item.question && item.blocking === true && 'Blocked for an answer'),
      ].filter(Boolean).join(' · ');
      thread.append(element('div', 'chat-question',
        element('strong', '', icon(item.icon), title),
        context && element('p', 'subtle', context),
        item.text && element('p', 'event-text', item.text),
        item.question && editor.form(item.question, (id, text) => answer(run.id, id, text), busy)));
      continue;
    }
    if (routine(item)) {
      const group = [item];
      while (index + 1 < activity.length && routine(activity[index + 1])) group.push(activity[++index]);
      const count = `${group.length} update${group.length === 1 ? '' : 's'}`;
      const details = disclosure('activity', 'Activity', element('span', 'subtle', count));
      details.dataset.entry = `activity-${group[0].sequence ?? index}`;
      details.dataset.type = 'activity';
      for (const entry of group) {
        const row = element('div', 'activity-row', element('strong', '', `${entry.title}`),
          entry.text && element('p', 'event-text', entry.text));
        row.dataset.type = entry.type;
        details.append(row);
      }
      details.open = group.some(entry => entry.type.endsWith('.failed'));
      thread.append(details);
      continue;
    }
    if (!item.text && !item.image) continue;
    if (item.type === 'output.delta') {
      thread.append(renderAnswer(item.text));
      continue;
    }
    const entry = disclosure(item.icon, item.title);
    entry.dataset.entry = String(item.sequence ?? item.type);
    entry.dataset.type = item.type;
    entry.open = item.icon === 'error' || Boolean(item.image);
    if (item.text && item.type !== 'agent.completed') entry.append(element('p', 'event-text', item.text));
    if (item.image) {
      const image = element('img', 'attachment');
      image.src = item.image;
      image.alt = item.text || 'Model output';
      entry.append(image);
    }
    thread.append(entry);
  }
  return thread;
}

function copyResponse(text, answer, announce) {
  const copy = action('Copy response', 'copy', async () => {
    try {
      await navigator.clipboard.writeText(text);
      answer.querySelector('.copy-source')?.remove();
      copy.replaceChildren(icon('check'), element('span', 'sr-only', 'Copied'));
      announce('Response copied.');
      copy.addEventListener('blur', () => copy.replaceChildren(icon('copy'),
        element('span', 'sr-only', 'Copy response')), { once: true });
    } catch {
      let source = answer.querySelector('.copy-source');
      if (!source) {
        source = element('textarea', 'copy-source');
        source.value = text;
        source.readOnly = true;
        source.rows = 3;
        source.setAttribute('aria-label', 'Original response text');
        source.addEventListener('copy', event => {
          event.clipboardData.setData('text/plain', text);
          event.preventDefault();
        });
        answer.prepend(source);
      }
      source.focus();
      source.select();
      announce('Original response selected. Use your device’s copy command.');
    }
  }, true);
  copy.className = 'copy-response';
  return copy;
}

function evidenceFor(run, lane, reviews) {
  const { checks = [], manualChecks = [], dimensions = {}, score, scoreBasis, efficiencyBasis, gatePassed } = lane.evaluation || {};
  const details = disclosure('shield', checkSummary(lane.evaluation));
  details.className = 'evidence';
  details.dataset.entry = 'evidence';
  const results = element('ul', 'checks');
  for (const check of checks) {
    const passed = check.passed;
    const result = passed === true ? 'Passed' : passed === false ? 'Failed' : 'Pending';
    const text = element('div', '', element('strong', '', `${check.id} · ${result}`),
      element('p', '', check.label), element('p', 'subtle', check.evidence));
    results.append(element('li', '', icon(passed === true ? 'check' : passed === false ? 'cross' : 'clock'), text));
  }
  details.append(results);
  if (gatePassed != null) details.append(element('p', '', gatePassed ? 'Safety gate passed' : 'Safety gate failed'));
  const clean = firstPassClean(run, lane);
  if (clean != null) details.append(element('p', '', clean ? 'First pass clean' : 'First pass did not meet all checks'));
  if (manualChecks.length) {
    details.append(element('h4', '', 'Manual checks'));
    const manual = element('ul', 'checks');
    for (const check of manualChecks) {
      manual.append(element('li', '', icon(check.passed === true ? 'check' : check.passed === false ? 'cross' : 'clock'),
        element('span', '', check.label ?? check.id ?? 'Manual check'), element('small', 'subtle', check.evidence ?? '')));
    }
    details.append(manual);
  }
  const scoreLabels = {
    full: 'Quality, coverage and full efficiency',
    'quality-coverage-cost-latency': 'Quality, coverage, cost and latency',
    'quality-coverage': 'Quality and coverage',
    manual: 'Human review',
  };
  if (scoreLabels[scoreBasis]) details.append(element('p', 'subtle', scoreLabels[scoreBasis]));
  if (efficiencyBasis === 'cost-latency') details.append(element('p', 'subtle', 'Efficiency uses cost and latency.'));
  if (Number.isFinite(score)) {
    const breakdown = element('dl', 'breakdown');
    for (const [label, value] of Object.entries(dimensions)) {
      breakdown.append(element('dt', '', label), element('dd', '', formatNumber(value)));
    }
    breakdown.append(element('dt', '', 'Automatic score'), element('dd', '', formatNumber(score)));
    details.append(breakdown);
  }
  const criteria = run.scenario?.reviewCriteria ?? run.scenario?.criteria ?? [];
  const criterionLabels = new Map(criteria.map(item => [item.id, item.label ?? item.id]));
  for (const review of reviews) {
    const time = new Date(review.occurredAt).toLocaleString();
    details.append(element('div', 'review-entry',
      element('strong', '', `${review.reviewer} · ${formatNumber(review.previousScore)} → ${formatNumber(review.score)}`),
      element('p', '', review.reason),
      review.ratings && element('ul', 'review-ratings', Object.entries(review.ratings).map(([id, value]) =>
        element('li', '', element('strong', '', `${criterionLabels.get(id) ?? id} · ${value}/5`),
          review.notes?.[id] && element('span', 'subtle', review.notes[id])))),
      element('time', 'subtle', time)));
  }
  return details;
}

function buildLane(run, lane, model, announce, editor, answer, busy, review) {
  const heading = element('h3', '', modelName(model));
  const article = element('article', 'lane');
  article.dataset.lane = lane.modelId;
  article.dataset.status = lane.status ?? '';
  article.setAttribute('aria-label', model.label ?? model.id);
  article.append(element('header', 'lane-header', heading, stateLabel(lane.status)));
  const activity = timeline(run, lane);
  const body = element('div', 'transcript', buildActivity(activity, run, editor, answer, busy));
  if (run.id) {
    body.tabIndex = 0;
    body.setAttribute('role', 'region');
    body.setAttribute('aria-label', `${model.label ?? model.id} response and checks`);
  }
  const hasStream = activity.some(item => item.type === 'output.delta' || item.type === 'agent.completed');
  if (lane.status === 'running' && !hasStream && !activity.some(item => item.question)) {
    body.append(element('p', 'pending', 'Waiting for output…'));
  }
  const { inputTokens, outputTokens, latencyMs } = lane.metrics || {};
  const tokens = formatNumber(sumIfKnown([inputTokens, outputTokens]));
  const footer = element('div', 'lane-footer');
  const timing = timingText({ activeMs: lane.activeMs, humanWaitMs: lane.humanWaitMs });
  const wall = wallMs(lane);
  if (lane.evaluation) {
    footer.append(evidenceFor(run, lane, (run.reviews || []).filter(item => item.modelId === lane.modelId)));
  }
  footer.append(element('div', 'metrics',
    metric('usage', `${tokens} tokens`, 'Input and output'),
    Number.isFinite(latencyMs) && metric('clock', `Latency ${duration(latencyMs)}`, 'Model latency'),
    timing && element('span', 'metric subtle', timing)));
  const { models = [], failedStep, attempts = [] } = lane.metrics || {};
  const directEffort = lane.metrics?.appliedEffort ?? lane.metrics?.effectiveSettings?.effort;
  const responseModel = lane.metrics?.responseModel;
  const appliedMode = lane.metrics?.appliedMode ?? lane.metrics?.effectiveSettings?.mode;
  const failureKind = lane.metrics?.failureKind ?? lane.metrics?.failedStep?.failureKind;
  const retryable = lane.metrics?.retryable ?? lane.metrics?.failedStep?.retryable;
  if (responseModel || directEffort || appliedMode || lane.metrics?.costBasis || failureKind || typeof retryable === 'boolean') {
    const details = disclosure('model', 'Call details');
    details.dataset.entry = 'call-details';
    details.append(element('p', 'subtle', [responseModel && `Response model ${responseModel}`,
      directEffort && `Applied effort ${directEffort}`,
      appliedMode && `Applied mode ${appliedMode}`,
      lane.metrics?.costBasis && `Cost basis ${lane.metrics.costBasis}`,
      failureKind && `Failure ${failureKind}`,
      typeof retryable === 'boolean' && (retryable ? 'Retryable' : 'Not retryable')].filter(Boolean).join(' · ')));
    footer.append(details);
  }
  if (models.length > 1 || failedStep) {
    const steps = disclosure('branch', 'Route steps');
    steps.dataset.entry = 'steps';
    for (const step of models) steps.append(stepEffect(step));
    if (failedStep) steps.append(stepEffect(failedStep, true));
    footer.append(steps);
  }
  if (attempts.length) {
    const details = disclosure('activity', 'Attempts');
    details.dataset.entry = 'attempts';
    for (const attempt of attempts) details.append(stepEffect(attempt));
    footer.append(details);
  }
  const terminal = ['completed', 'partial', 'failed', 'cancelled'].includes(lane.status);
  const reviewSummary = element('details', 'review-summary');
  reviewSummary.dataset.entry = 'review-summary';
  reviewSummary.open = terminal;
  reviewSummary.append(element('summary', '', icon('sparkles'), element('span', '', terminal ? 'Review summary' : 'Final output'),
    icon('chevron'), stateLabel(lane.status)));
  const product = lane.output ? finalProduct(run, lane, model) : null;
  if (product instanceof Node) reviewSummary.append(element('div', 'final-product', product));
  if (lane.output) {
    const finalAnswer = product instanceof Node ? null : renderAnswer(lane.output);
    const copy = finalAnswer ? copyResponse(lane.output, finalAnswer, announce) : null;
    const title = lane.status === 'completed' ? 'Final response' : 'Partial response';
    reviewSummary.append(element('h4', 'response-heading', icon('message'), element('span', '', title), copy), finalAnswer);
    if (!isActive(run)) reviewSummary.append(element('div', 'answer-review',
      action('Score final product', 'edit', () => review([{ modelId: lane.modelId, output: lane.output }]))));
  } else if (terminal) {
    reviewSummary.append(element('p', 'subtle', 'No text returned.'));
  }
  if (run.id) reviewSummary.append(element('div', 'metrics',
    metric('clock', `Wall ${duration(wall)}`, 'Lane wall time'),
    metric('cost', costText(lane.metrics), 'Model spend')));
  reviewSummary.append(footer);
  article.append(body, reviewSummary);
  return article;
}

function stepEffect(step, failed = false) {
  const settings = step.effectiveSettings ?? {};
  const outcome = { completed: 'Complete', failed: 'Failed', question: 'Asked a question' };
  return element('div', 'review-entry',
    element('strong', '', [step.step && `Step ${step.step}`, step.attempt && `Attempt ${step.attempt}`,
      step.label ?? step.id, failed ? 'Failed' : outcome[step.outcome]]
      .filter(Boolean).join(' · ')),
    element('p', 'metrics',
      metric('clock', `Latency ${duration(step.latencyMs)}`, 'Model latency'),
      metric('cost', costText(step), 'Model spend')),
    element('p', 'subtle', [
      Number.isFinite(step.inputTokens) && `${formatNumber(step.inputTokens)} input tokens`,
      Number.isFinite(step.outputTokens) && `${formatNumber(step.outputTokens)} output tokens`,
      step.responseModel && `Response model ${step.responseModel}`,
      step.appliedEffort && `Applied effort ${step.appliedEffort}`,
      step.failureKind && `Failure ${step.failureKind}`,
      typeof step.retryable === 'boolean' && (step.retryable ? 'Retryable' : 'Not retryable'),
      typeof settings.effort === 'string' && `Effort ${settings.effort}`,
      Number.isFinite(settings.maxTokens) && `Output limit ${formatNumber(settings.maxTokens)}`,
      Number.isFinite(settings.temperature) && `Temperature ${formatNumber(settings.temperature)}`,
      typeof settings.stream === 'boolean' && (settings.stream ? 'Streaming' : 'Buffered'),
    ].filter(Boolean).join(' · ')));
}

export function reviewableAnswers(run) {
  if (isActive(run)) return [];
  return (run.lanes ?? []).filter(lane => lane.status === 'completed' && lane.output?.trim())
    .map(({ modelId, output }) => ({ modelId, output }));
}

function resourcePanel(resources) {
  const details = disclosure('activity', 'Runner resources', element('span', 'subtle',
    `${formatNumber(resources.samples?.length ?? 0)} samples`));
  details.className = 'resources';
  details.append(element('p', 'subtle', 'These totals can include other activity in the same environment. They do not measure provider hardware.'));
  const data = element('dl', 'resource-grid');
  for (const [label, value, provenance] of resourceRows(resources)) {
    const entry = element('div', '', element('dt', 'subtle', label), element('dd', '', value));
    if (provenance) entry.title = provenance;
    data.append(entry);
  }
  details.append(data);
  for (const warning of resources.warnings ?? []) details.append(element('p', 'subtle', warning));
  return details;
}

function benchmark(run, modelFor, review, lanes) {
  const { wall, tokens, costUsd, knownCostUsd, costBasis, partialSpend, costPerCleanPass, firstPassCleanCount, firstPassUnknownCount } = runTotals(run);
  const title = element('h2', '', icon('chart'), 'Benchmark');
  const totals = element('div', 'metrics', metric('clock', wall, 'Wall time'),
    metric('usage', `${tokens} tokens`, 'Total tokens'), metric('cost', partialSpend
      ? costText({ knownCostUsd, costBasis }) : costText({ costUsd, costBasis }),
      partialSpend ? 'Known spend subtotal' : costBasis === 'tariff_estimate' ? 'Estimated model cost from tariff' : 'Model cost'),
    metric('check', `${firstPassCleanCount} clean`, 'First pass clean answers'),
    Number.isFinite(costPerCleanPass) ? metric('cost', money(costPerCleanPass), 'Cost per clean first pass') : null);
  if (firstPassUnknownCount) totals.append(element('small', 'subtle', `${firstPassUnknownCount} first-pass result${firstPassUnknownCount === 1 ? '' : 's'} unknown`));
  const content = document.createDocumentFragment();
  const answers = reviewableAnswers(run);
  const startReview = answers.length ? action('Score final products', 'edit', () => review(answers)) : null;
  content.append(element('div', 'answer-review', startReview ?? element('p', 'subtle', 'No usable answer to review.')));
  content.append(element('div', 'benchmark-heading', title, totals));
  const table = element('table', '');
  table.setAttribute('aria-label', run.example ? 'Simulated benchmark scores' : 'Benchmark scores');
  const head = element('tr', '');
  for (const label of ['Model', 'Score / 100', 'Checks', 'Input tokens', 'Output tokens', 'Cost', 'First token', 'Latency']) {
    const column = element('th', '', label);
    column.scope = 'col';
    head.append(column);
  }
  const tbody = element('tbody', '');
  for (const lane of rankedLanes(run)) {
    const model = modelFor(lane.modelId);
    const { inputTokens, outputTokens, latencyMs, ttftMs } = lane.metrics || {};
    const value = laneScore(lane);
    const score = element('td', 'score', formatNumber(value));
    if (lane.reviewedScore != null) {
      score.append(element('small', 'subtle', 'Manual'));
      if (lane.reviewSummary) score.append(element('small', 'subtle',
        `${lane.reviewSummary.reviewerCount} reviewer${lane.reviewSummary.reviewerCount === 1 ? '' : 's'} · spread ${formatNumber(lane.reviewSummary.spread)}`));
    }
    else if (lane.evaluation?.scoreBasis === 'quality-coverage') score.append(element('small', 'subtle', 'Provisional'));
    if (lane.evaluation?.gatePassed === false) score.append(element('small', 'subtle', 'Gate failed'));
    const checks = lane.evaluation ? action(checkSummary(lane.evaluation), 'shield', () => {
      const evidence = [...lanes.children].find(item => item.dataset.lane === lane.modelId)?.querySelector('.evidence');
      if (evidence) {
        evidence.open = true;
        evidence.querySelector('summary').focus({ preventScroll: true });
        evidence.scrollIntoView({ block: 'nearest', inline: 'center' });
      }
    }) : stateLabel(lane.status);
    tbody.append(element('tr', '', element('td', '', modelName(model)), score, element('td', '', checks),
      ...[formatNumber(inputTokens), formatNumber(outputTokens), costText(lane.metrics), duration(ttftMs), duration(latencyMs)]
        .map(value => element('td', '', value))));
  }
  table.append(element('thead', '', head), tbody);
  const scroller = element('div', 'table-scroll', table);
  scroller.tabIndex = 0;
  scroller.setAttribute('role', 'region');
  scroller.setAttribute('aria-label', 'Score comparison');
  content.append(scroller);
  if (run.resources) content.append(resourcePanel(run.resources));
  return content;
}

export function showRun({ run, selected, modelFor, lanes, benchmarkPanel, review, announce, editor, answer, busy }) {
  const snapshot = run || { lanes: selected.map(modelId => ({ modelId, status: 'ready' })) };
  const sameRun = run && lanes.dataset.run === run.id;
  const questionFocus = sameRun ? editor.capture(lanes) : null;
  editor.sync(run);
  const previous = new Map([...lanes.children].map(node => [node.dataset.lane, node]));
  const fragment = document.createDocumentFragment();
  const scrollPositions = [];
  let focus;
  for (const lane of snapshot.lanes) {
    const model = modelFor(lane.modelId);
    const node = buildLane(snapshot, lane, model, announce, editor, answer, busy, review);
    const old = previous.get(lane.modelId);
    if (sameRun && old) {
      const previousTranscript = old.querySelector('.transcript');
      const transcript = node.querySelector('.transcript');
      scrollPositions.push([transcript, previousTranscript.scrollTop]);
      if (previousTranscript === document.activeElement) focus = transcript;
      if (questionFocus && old.contains(document.activeElement)) focus = transcript;
      if (old.querySelector('.copy-response') === document.activeElement) {
        focus = node.querySelector('.copy-response') ?? transcript;
      }
      const expanded = new Map([...old.querySelectorAll('details')].map(d => [d.dataset.entry, d.open]));
      const active = old.contains(document.activeElement) ? document.activeElement.closest('details')?.dataset.entry : null;
      for (const details of node.querySelectorAll('details')) {
        if (expanded.has(details.dataset.entry)) details.open = expanded.get(details.dataset.entry);
        if (details.dataset.entry === active) focus = details.querySelector('summary');
      }
    }
    fragment.append(node);
  }
  if (!run) {
    for (const lane of fragment.children) {
      lane.querySelector('.transcript').append(element('p', 'subtle',
        'The transcript will appear here when the run starts.'));
      lane.querySelector('.lane-footer').remove();
    }
  }
  if (!snapshot.lanes.length) fragment.append(element('p', 'empty', 'Select at least one available model.'));
  lanes.dataset.run = run?.id ?? '';
  const left = lanes.scrollLeft;
  lanes.replaceChildren(fragment);
  lanes.scrollLeft = sameRun ? left : 0;
  for (const [transcript, top] of scrollPositions) transcript.scrollTop = top;
  focus?.focus({ preventScroll: true });
  editor.restore(lanes, questionFocus);
  benchmarkPanel.hidden = !run || isActive(run);
  if (benchmarkPanel.hidden) benchmarkPanel.replaceChildren();
  else benchmarkPanel.replaceChildren(benchmark(run, modelFor, review, lanes));
}
