import {
  answerBlocks, checkSummary, duration, formatNumber, isActive, laneScore, modelIcon, money,
  rankedLanes, resourceRows, runTotals, sumIfKnown, timeline,
} from './runs.js';

export function element(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children.filter(child => child !== null && child !== undefined));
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
  const name = modelIcon(model);
  return element('span', `mark ${name}`, icon(name));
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

function buildActivity(run, activity) {
  const list = element('ol', 'timeline');
  for (const item of activity) {
    const elapsed = Date.parse(item.occurredAt) - Date.parse(run.createdAt);
    const time = Number.isFinite(elapsed) ? element('time', 'offset', duration(elapsed)) : null;
    if (time) {
      time.dateTime = item.occurredAt;
      time.title = new Date(item.occurredAt).toLocaleString();
    }
    let row;
    if (item.text || item.image) {
      row = disclosure(item.icon, item.title, time);
      row.dataset.entry = String(item.sequence ?? item.type);
      row.dataset.type = item.type;
      row.open = ['error', 'thought', 'message'].includes(item.icon) || Boolean(item.image);
      if (item.text) row.append(element('p', 'event-text', item.text));
      if (item.image) {
        const image = element('img', 'attachment');
        image.src = item.image;
        image.alt = item.text || 'Model output';
        row.append(image);
      }
    } else {
      row = element('div', 'event-line', icon(item.icon), element('span', '', item.title), time);
    }
    list.append(element('li', '', row));
  }
  return list;
}

function appendProse(node, text) {
  for (const line of text.split(/(\r\n?|\n)/)) {
    const heading = /^ {0,3}#{1,6}[ \t]+(.+)$/.exec(line);
    const row = heading ? element('strong', 'answer-title') : node;
    const content = heading ? heading[1] : line;
    let start = 0;
    for (const { 0: token, 1: code, 2: bold, index } of content.matchAll(/`([^`]+)`|\*\*([^*]+)\*\*/g)) {
      row.append(content.slice(start, index), code ? element('code', '', code) : element('strong', '', bold));
      start = index + token.length;
    }
    row.append(content.slice(start));
    if (heading) node.append(row);
  }
}

export function renderAnswer(text) {
  const answer = element('div', 'answer');
  // Model output is untrusted. Every token enters the DOM as text.
  for (const block of answerBlocks(text)) {
    if (block.kind === 'code') {
      const label = block.language ? element('div', 'code-language', block.language) : null;
      answer.append(element('div', 'answer-code', label, element('pre', '', element('code', '', block.text))));
    } else {
      const prose = element('div', 'answer-prose');
      appendProse(prose, block.text);
      answer.append(prose);
    }
  }
  return answer;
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

function evidenceFor(lane, reviews) {
  const { checks = [], dimensions = {}, score, gatePassed } = lane.evaluation || {};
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
  if (Number.isFinite(score)) {
    const breakdown = element('dl', 'breakdown');
    for (const [label, value] of Object.entries(dimensions)) {
      breakdown.append(element('dt', '', label), element('dd', '', formatNumber(value)));
    }
    breakdown.append(element('dt', '', 'Automatic score'), element('dd', '', formatNumber(score)));
    details.append(breakdown);
  }
  for (const review of reviews) {
    const time = new Date(review.occurredAt).toLocaleString();
    details.append(element('div', 'review-entry',
      element('strong', '', `${review.reviewer} · ${formatNumber(review.previousScore)} → ${formatNumber(review.score)}`),
      element('p', '', review.reason), element('time', 'subtle', time)));
  }
  return details;
}

function buildLane(run, lane, model, announce) {
  const heading = element('h3', '', modelName(model));
  const article = element('article', 'lane');
  article.dataset.lane = lane.modelId;
  article.setAttribute('aria-label', model.label ?? model.id);
  article.append(element('header', 'lane-header', heading, stateLabel(lane.status)));
  const activity = timeline(run, lane);
  const body = element('div', 'transcript', buildActivity(run, activity));
  if (run.id) {
    body.tabIndex = 0;
    body.setAttribute('role', 'region');
    body.setAttribute('aria-label', `${model.label ?? model.id} response and checks`);
  }
  const hasStream = activity.some(item => item.type === 'output.delta' || item.type === 'agent.completed');
  if (lane.output && (lane.status === 'completed' || !hasStream)) {
    const answer = renderAnswer(lane.output);
    const copy = copyResponse(lane.output, answer, announce);
    const title = lane.status === 'completed' ? 'Final response' : 'Partial response';
    body.append(element('h4', 'response-heading', icon('message'), element('span', '', title), copy), answer);
  } else if (lane.status === 'completed') {
    body.append(element('p', 'subtle', 'No text returned.'));
  } else if (lane.status === 'running' && !hasStream) {
    body.append(element('p', 'pending', 'Waiting for output…'));
  }
  const { inputTokens, outputTokens, costUsd, latencyMs } = lane.metrics || {};
  const tokens = formatNumber(sumIfKnown([inputTokens, outputTokens]));
  const footer = element('div', 'lane-footer');
  if (lane.evaluation) {
    footer.append(evidenceFor(lane, (run.reviews || []).filter(item => item.modelId === lane.modelId)));
  }
  footer.append(element('div', 'metrics',
    metric('usage', `${tokens} tokens`, 'Input and output'),
    metric('cost', money(costUsd), 'Estimated cost'),
    metric('clock', duration(latencyMs), 'Latency')));
  body.append(footer);
  article.append(body);
  return article;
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
  const { wall, tokens, cost } = runTotals(run);
  const title = element('h2', '', icon('chart'), 'Benchmark');
  const totals = element('div', 'metrics', metric('clock', wall, 'Wall time'),
    metric('usage', `${tokens} tokens`, 'Total tokens'), metric('cost', cost, 'Estimated model cost'));
  const content = document.createDocumentFragment();
  content.append(element('div', 'benchmark-heading', title, totals));
  const table = element('table', '');
  table.setAttribute('aria-label', run.example ? 'Simulated benchmark scores' : 'Benchmark scores');
  const head = element('tr', '');
  for (const label of ['Model', 'Score / 100', 'Checks', 'Input tokens', 'Output tokens', 'Cost', 'First token', 'Latency', 'Review']) {
    const column = element('th', '', label);
    column.scope = 'col';
    head.append(column);
  }
  const tbody = element('tbody', '');
  for (const lane of rankedLanes(run)) {
    const model = modelFor(lane.modelId);
    const { inputTokens, outputTokens, latencyMs, ttftMs, costUsd } = lane.metrics || {};
    const value = laneScore(lane);
    const score = element('td', 'score', formatNumber(value));
    if (lane.reviewedScore != null) score.append(element('small', 'subtle', 'Manual'));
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
    const reviewButton = lane.status === 'completed' ? action('Score', 'edit', () => review(lane, model)) : null;
    if (reviewButton) reviewButton.setAttribute('aria-label', `Review ${model.label ?? model.id}`);
    tbody.append(element('tr', '', element('td', '', modelName(model)), score, element('td', '', checks),
      ...[formatNumber(inputTokens), formatNumber(outputTokens), money(costUsd), duration(ttftMs), duration(latencyMs)]
        .map(value => element('td', '', value)), element('td', '', reviewButton)));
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

export function showRun({ run, selected, modelFor, lanes, benchmarkPanel, review, announce }) {
  const snapshot = run || { lanes: selected.map(modelId => ({ modelId, status: 'ready' })) };
  const sameRun = run && lanes.dataset.run === run.id;
  const previous = new Map([...lanes.children].map(node => [node.dataset.lane, node]));
  const fragment = document.createDocumentFragment();
  const scrollPositions = [];
  let focus;
  for (const lane of snapshot.lanes) {
    const model = modelFor(lane.modelId);
    const node = buildLane(snapshot, lane, model, announce);
    const old = previous.get(lane.modelId);
    if (sameRun && old) {
      const previousTranscript = old.querySelector('.transcript');
      const transcript = node.querySelector('.transcript');
      scrollPositions.push([transcript, previousTranscript.scrollTop]);
      if (previousTranscript === document.activeElement) focus = transcript;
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
  if (sameRun) lanes.scrollLeft = left;
  for (const [transcript, top] of scrollPositions) transcript.scrollTop = top;
  focus?.focus({ preventScroll: true });
  benchmarkPanel.hidden = !run || isActive(run);
  if (benchmarkPanel.hidden) benchmarkPanel.replaceChildren();
  else benchmarkPanel.replaceChildren(benchmark(run, modelFor, review, lanes));
}
