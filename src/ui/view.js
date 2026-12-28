import { creativeBriefs } from '../scenarios/creative-briefs.js';
import {
  checkSummary, compactElapsed, costText, duration, firstPassClean, formatNumber, getRatingLabels, isActive, isLaneRetryable,
  isLaneTruncated, laneLiveProgress, laneStopReason, modeLabel, money, rankedLanes, resourceRows,
  runTotals,
  sumIfKnown, timeline, truncationNotice, wallMs,
} from './runs.js';
import { providerLogo } from './logos.js';
import { questionContext, timingText, waitingForLane } from './questions.js';
import { renderRichAnswer as renderAnswer } from './rich-output.js';
import { finalProduct } from './product.js';
import { effortLabel } from './setup.js';
import { formatDateTimeIntl, t, tp } from './i18n.js';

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
  completed: ['event', 'status.completed'], cancelled: ['stop', 'status.cancelled'], partial: ['error', 'status.partial'],
  running: ['activity', 'status.running'], queued: ['clock', 'status.queued'], failed: ['error', 'status.failed'],
  waiting: ['message', 'status.waiting'], truncated: ['error', 'status.truncated'],
};

export function stateLabel(status, overrideLabel) {
  const [symbol, key] = states[status] ?? ['clock', 'status.ready'];
  return element('span', 'state', icon(symbol), overrideLabel ?? t(key));
}

function truncationBanner(lane) {
  const notice = truncationNotice(lane);
  if (!notice) return null;
  const banner = element('div', 'lane-truncation-banner',
    element('strong', 'lane-truncation-title', icon('error'), element('span', '', notice.label)),
    element('p', 'lane-truncation-detail', notice.detail));
  banner.setAttribute('role', 'alert');
  return banner;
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

function parseTime(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function laneStartedAtMs(run, lane) {
  return parseTime(lane?.startedAt) ?? parseTime(run?.startedAt) ?? parseTime(run?.createdAt);
}

function isLaneConnected(run, lane) {
  const laneId = lane?.id ?? lane?.modelId;
  const events = run?.events ?? [];
  if (lane?.metrics?.responseModel) return true;
  return events.some(event => (event.laneId === laneId || event.laneId === lane?.modelId) && (
    event.type === 'usage.recorded'
    || event.type === 'message_start'
    || event.type === 'response.created'
    || event.type === 'response.in_progress'
    || event.type === 'tool.called'
  ));
}

function formatThoughtDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return null;
  if (ms < 1000) return '<1s';
  return compactElapsed(ms);
}

const priorStepBoundaryTypes = new Set(['output.delta', 'tool.called', 'tool.completed', 'tool.failed', 'agent.completed']);
const nextStepBoundaryTypes = new Set(['output.delta', 'tool.called', 'agent.completed']);

function reasoningTiming(item, activity, index, run, lane, liveThinking, now) {
  let stepStartIndex = 0;
  let hasPriorStep = false;
  for (let i = index - 1; i >= 0; i -= 1) {
    if (activity[i].type === 'agent.started') {
      stepStartIndex = i;
      hasPriorStep = activity.slice(0, i).some(prev => prev.type === 'agent.completed' || prev.type === 'agent.started');
      break;
    }
  }
  let priorBoundary = null;
  for (let i = index - 1; i >= stepStartIndex; i -= 1) {
    if (priorStepBoundaryTypes.has(activity[i].type)) {
      priorBoundary = activity[i];
      break;
    }
  }
  const initialBlock = !priorBoundary;
  const startMs = initialBlock
    ? (hasPriorStep
      ? (parseTime(activity[stepStartIndex]?.occurredAt) ?? laneStartedAtMs(run, lane) ?? parseTime(item.occurredAt))
      : (laneStartedAtMs(run, lane) ?? parseTime(activity[stepStartIndex]?.occurredAt) ?? parseTime(item.occurredAt)))
    : (parseTime(priorBoundary.endedAt) ?? parseTime(priorBoundary.occurredAt) ?? parseTime(item.occurredAt));

  if (liveThinking) {
    return {
      startMs,
      elapsedMs: startMs !== null ? Math.max(0, now - startMs) : null,
      durationMs: null,
    };
  }
  const nextBoundary = activity.slice(index + 1).find(next =>
    nextStepBoundaryTypes.has(next.type) && parseTime(next.occurredAt) !== null);
  const endMs = parseTime(nextBoundary?.occurredAt) ?? parseTime(lane?.finishedAt) ?? parseTime(item.endedAt);
  let durationMs = startMs !== null && endMs !== null ? Math.max(0, endMs - startMs) : null;
  if (durationMs === null && initialBlock && Number.isFinite(lane?.metrics?.ttftMs) && lane.metrics.ttftMs >= 0) {
    durationMs = lane.metrics.ttftMs;
  }
  return {
    startMs,
    elapsedMs: null,
    durationMs,
  };
}

function formatActivityAge(ms) {
  if (!Number.isFinite(ms) || ms < 5000) return t('run.activeNow');
  return t('run.activeAgo', { elapsed: compactElapsed(ms) });
}

function formatStreamMetrics({ chars = 0, lines = 0, tokens = null } = {}) {
  const parts = [];
  if (chars > 0) parts.push(t('run.chars', { count: formatNumber(chars) }));
  if (lines > 0) parts.push(tp('run.lines', lines, { count: formatNumber(lines) }));
  if (Number.isFinite(tokens) && tokens > 0) parts.push(t('run.tokensShort', { count: formatNumber(tokens) }));
  return parts.join(' · ');
}

function renderReasoningContent(text) {
  const container = element('div', 'reasoning-content');
  const paragraphs = String(text ?? '').trim().split(/\r?\n[ \t]*\r?\n+/).filter(Boolean);
  if (!paragraphs.length) {
    container.append(element('p', 'event-text', String(text ?? '')));
    return container;
  }
  for (const para of paragraphs) {
    container.append(element('p', 'event-text', para));
  }
  return container;
}

export function updateLiveTimers(root, now = Date.now()) {
  if (!root?.querySelectorAll) return;
  for (const timer of root.querySelectorAll('[data-timer-start]')) {
    const startMs = Number(timer.dataset?.timerStart ?? timer.getAttribute?.('data-timer-start'));
    if (!Number.isFinite(startMs)) continue;
    const prefix = timer.dataset?.timerPrefix ?? timer.getAttribute?.('data-timer-prefix') ?? '';
    timer.textContent = `${prefix}${compactElapsed(Math.max(0, now - startMs))}`;
  }
  for (const badge of root.querySelectorAll('[data-activity-at]')) {
    const atMs = Number(badge.dataset?.activityAt ?? badge.getAttribute?.('data-activity-at'));
    if (!Number.isFinite(atMs)) continue;
    badge.textContent = formatActivityAge(Math.max(0, now - atMs));
  }
}

function buildActivity(activity, run, lane, editor, answer, busy, options = {}) {
  const { announce, expandedCodeBlocks, onToggleCodeExpand, now = Date.now(), progress = laneLiveProgress(run, lane) } = options;
  const thread = element('div', 'chat-activity');
  const routine = item => item.type.startsWith('tool.')
    || item.type.startsWith('lane.') || item.type === 'agent.started';
  let lastOutputDeltaIndex = -1;
  for (let i = 0; i < activity.length; i += 1) {
    if (activity[i].type === 'output.delta') lastOutputDeltaIndex = i;
  }
  for (let index = 0; index < activity.length; index += 1) {
    const item = activity[index];
    if (item.type === 'reasoning.summary') {
      if (!item.text?.trim()) continue;
      const hasLaterOutput = activity.slice(index + 1)
        .some(next => next.type === 'output.delta' || next.type === 'agent.completed');
      const liveThinking = lane?.status === 'running' && !hasLaterOutput && !lane?.output?.trim();
      const timing = reasoningTiming(item, activity, index, run, lane, liveThinking, now);
      const labelNode = element('span', liveThinking ? 'reasoning-label reasoning-shimmer' : 'reasoning-label',
        liveThinking ? t('run.thinking')
          : (formatThoughtDuration(timing.durationMs) ? t('run.thoughtFor', { duration: formatThoughtDuration(timing.durationMs) }) : t('run.thought')));
      let elapsedNode = null;
      if (liveThinking && timing.startMs !== null) {
        elapsedNode = element('span', 'reasoning-elapsed', `· ${compactElapsed(timing.elapsedMs)}`);
        elapsedNode.dataset.timerStart = String(timing.startMs);
        elapsedNode.dataset.timerPrefix = '· ';
      }
      let metaNode = null;
      if (liveThinking) {
        const metaText = formatStreamMetrics({
          chars: item.text.length,
          tokens: progress.reasoningTokens,
        });
        if (metaText) metaNode = element('span', 'reasoning-meta', `· ${metaText}`);
      }
      const pulse = liveThinking ? element('span', 'status-pulse status-pulse-thought') : null;
      if (pulse) pulse.setAttribute('aria-hidden', 'true');
      const summary = element('summary', '', icon('thought'), pulse, labelNode, elapsedNode, metaNode, icon('chevron'));
      const details = element('details', liveThinking ? 'reasoning-block is-thinking' : 'reasoning-block', summary);
      details.dataset.entry = `reasoning-${item.sequence ?? index}`;
      details.dataset.type = 'reasoning.summary';
      details.open = liveThinking;
      details.append(renderReasoningContent(item.text));
      thread.append(details);
      continue;
    }
    if (item.type.startsWith('question.')) {
      const title = item.title;
      const context = item.type === 'question.asked' && [
        questionContext({ ...item, blocking: item.question ? item.blocking : undefined }),
        !item.reused && (item.runBlocked === true ? t('question.wholeRunBlocked')
          : !item.question && item.blocking === true && t('question.blockedForAnswer')),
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
      const count = tp('run.updates', group.length);
      const details = disclosure('activity', t('run.activity'), element('span', 'subtle', count));
      details.className = 'activity-disclosure';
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
      const isStreaming = lane?.status === 'running' && index === lastOutputDeltaIndex;
      const message = element('div', isStreaming ? 'chat-message is-streaming' : 'chat-message',
        renderAnswer(item.text, {
          streaming: isStreaming,
          showCopy: true,
          expandedBlocks: expandedCodeBlocks,
          onToggleExpand: onToggleCodeExpand,
          onCopy: announce,
        }));
      if (isStreaming) {
        const pulse = element('span', 'status-pulse');
        pulse.setAttribute('aria-hidden', 'true');
        const lineCount = item.text ? item.text.replace(/\r?\n$/, '').split(/\r\n?|\n/).length : 0;
        const metricsText = formatStreamMetrics({
          chars: item.text.length,
          lines: lineCount,
          tokens: progress.outputTokens,
        });
        const startMs = laneStartedAtMs(run, lane);
        const elapsedMs = startMs !== null ? Math.max(0, now - startMs) : 0;
        const timer = startMs !== null ? element('span', 'chat-elapsed', compactElapsed(elapsedMs)) : null;
        if (timer) timer.dataset.timerStart = String(startMs);
        const indicator = element('div', 'chat-streaming-indicator',
          pulse,
          element('span', 'chat-streaming-label', t('run.streamingResponse')),
          metricsText && element('span', 'chat-streaming-metrics', metricsText),
          timer);
        indicator.dataset.phase = 'streaming';
        message.append(indicator);
      }
      thread.append(message);
      continue;
    }
    const entry = disclosure(item.icon, item.title);
    entry.dataset.entry = String(item.sequence ?? item.type);
    entry.dataset.type = item.type;
    entry.open = item.icon === 'error' || Boolean(item.image);
    if (item.text) entry.append(item.type === 'agent.completed'
      ? renderAnswer(item.text, { showCopy: true, onCopy: announce }) : element('p', 'event-text', item.text));
    if (item.image) {
      const image = element('img', 'attachment');
      image.src = item.image;
      image.alt = item.text || t('run.modelOutputAlt');
      entry.append(image);
    }
    thread.append(entry);
  }
  return thread;
}

function copyResponse(text, answer, announce) {
  const copy = action(t('run.copyResponse'), 'copy', async () => {
    try {
      await navigator.clipboard.writeText(text);
      answer.querySelector('.copy-source')?.remove();
      copy.replaceChildren(icon('check'), element('span', 'sr-only', t('run.copied')));
      announce(t('run.responseCopied'));
      copy.addEventListener('blur', () => copy.replaceChildren(icon('copy'),
        element('span', 'sr-only', t('run.copyResponse'))), { once: true });
    } catch {
      let source = answer.querySelector('.copy-source');
      if (!source) {
        source = element('textarea', 'copy-source');
        source.value = text;
        source.readOnly = true;
        source.rows = 3;
        source.setAttribute('aria-label', t('run.originalResponseAria'));
        source.addEventListener('copy', event => {
          event.clipboardData.setData('text/plain', text);
          event.preventDefault();
        });
        answer.prepend(source);
      }
      source.focus();
      source.select();
      announce(t('run.copyFallbackAnnounce'));
    }
  }, true);
  copy.className = 'copy-response';
  return copy;
}

function evidenceFor(run, lane, reviews) {
  const { checks = [], manualChecks = [], dimensions = {}, score, scoreBasis, efficiencyBasis, gatePassed } = lane.evaluation || {};
  const checksLabel = checkSummary(lane.evaluation);
  const details = disclosure('shield', t('evidence.title'),
    checksLabel !== '—' && element('span', 'subtle', checksLabel));
  details.className = 'evidence';
  details.dataset.entry = 'evidence';
  const results = element('ul', 'checks');
  for (const check of checks) {
    const passed = check.passed;
    const result = passed === true ? t('evidence.passed') : passed === false ? t('evidence.failed') : t('evidence.pending');
    const text = element('div', '', element('strong', '', `${check.id} · ${result}`),
      element('p', '', check.label), element('p', 'subtle', check.evidence));
    results.append(element('li', '', icon(passed === true ? 'check' : passed === false ? 'cross' : 'clock'), text));
  }
  details.append(results);
  if (gatePassed != null) details.append(element('p', '', gatePassed ? t('evidence.safetyGatePassed') : t('evidence.safetyGateFailed')));
  const clean = firstPassClean(run, lane);
  if (clean != null) details.append(element('p', '', clean ? t('evidence.firstPassClean') : t('evidence.firstPassNotClean')));
  if (manualChecks.length) {
    details.append(element('h4', '', t('evidence.manualChecks')));
    const manual = element('ul', 'checks');
    for (const check of manualChecks) {
      manual.append(element('li', '', icon(check.passed === true ? 'check' : check.passed === false ? 'cross' : 'clock'),
        element('span', '', check.label ?? check.id ?? t('evidence.manualCheck')), element('small', 'subtle', check.evidence ?? '')));
    }
    details.append(manual);
  }
  const scoreLabels = {
    full: t('evidence.score.full'),
    'quality-coverage-cost-latency': t('evidence.score.qualityCoverageCostLatency'),
    'quality-coverage': t('evidence.score.qualityCoverage'),
    manual: t('evidence.score.manual'),
    objective: t('evidence.score.objective'),
  };
  if (scoreLabels[scoreBasis]) details.append(element('p', 'subtle', scoreLabels[scoreBasis]));
  if (efficiencyBasis === 'cost-latency') details.append(element('p', 'subtle', t('evidence.efficiencyCostLatency')));
  if (Number.isFinite(score)) {
    const breakdown = element('dl', 'breakdown');
    for (const [label, value] of Object.entries(dimensions)) {
      breakdown.append(element('dt', '', label), element('dd', '', formatNumber(value)));
    }
    breakdown.append(element('dt', '', t('evidence.automaticScore')), element('dd', '', formatNumber(score)));
    details.append(breakdown);
  }
  if (lane.reviewSummary) {
    const { reviewerCount, spread } = lane.reviewSummary;
    details.append(element('p', 'subtle',
      tp('evidence.reviewerSummary', reviewerCount, { spread: formatNumber(spread) })));
  }
  const criteria = run.scenario?.reviewCriteria ?? run.scenario?.criteria ?? [];
  const criterionLabels = new Map(criteria.map(item => [item.id, item.label ?? item.id]));
  for (const review of reviews) {
    const time = formatDateTimeIntl(review.occurredAt, { dateStyle: 'medium', timeStyle: 'short' });
    details.append(element('div', 'review-entry',
      element('strong', '', `${review.reviewer} · ${formatNumber(review.previousScore)} → ${formatNumber(review.score)}`),
      element('p', '', review.reason),
      review.ratings && element('ul', 'review-ratings', ...Object.entries(review.ratings).map(([id, value]) =>
        element('li', '', element('strong', '', `${criterionLabels.get(id) ?? id} · ${value}/5`),
          review.notes?.[id] && element('span', 'subtle', review.notes[id])))),
      element('time', 'subtle', time),
      typeof review.blind === 'boolean' && element('small', 'subtle', review.blind ? t('evidence.blindReview') : t('evidence.inlineReview'))));
  }
  return details;
}

export function buildLane(run, lane, model, announce, editor, answer, busy, options = {}) {
  const { expandedCodeBlocks, onToggleCodeExpand, onRetryLane, retryingLanes, now = Date.now() } = options;
  const heading = element('h3', '', modelName(model));
  const article = element('article', 'lane');
  const truncated = isLaneTruncated(lane);
  const notice = truncated ? truncationNotice(lane) : null;
  const status = waitingForLane(run, lane) ? 'waiting' : (lane.status === 'completed' && truncated ? 'truncated' : lane.status);
  article.dataset.lane = lane.modelId;
  article.dataset.status = status ?? '';
  if (truncated) article.dataset.truncated = 'true';
  article.setAttribute('aria-label', model.label ?? model.id);
  let retryButton = null;
  if (onRetryLane && !run.example && isLaneRetryable(lane)) {
    const isRetrying = Boolean(retryingLanes?.has?.(lane.modelId));
    retryButton = element('button', 'lane-retry-button', icon('reset'), element('span', '', isRetrying ? t('run.retrying') : t('run.laneRetry')));
    retryButton.type = 'button';
    retryButton.dataset.laneRetry = lane.modelId;
    retryButton.title = t('run.laneRetryAria', { model: model.label ?? model.id });
    retryButton.setAttribute('aria-label', t('run.laneRetryAria', { model: model.label ?? model.id }));
    retryButton.disabled = Boolean(busy || isRetrying || lane.status === 'running' || lane.status === 'queued');
    retryButton.addEventListener('click', () => onRetryLane(lane.modelId));
  }
  const headerTrailing = retryButton
    ? element('div', 'lane-header-actions', retryButton, stateLabel(status, status === 'truncated' ? notice?.label : undefined))
    : stateLabel(status, status === 'truncated' ? notice?.label : undefined);
  article.append(element('header', 'lane-header', heading, headerTrailing));
  const activity = timeline(run, lane);
  const progress = laneLiveProgress(run, lane);
  const banner = truncated ? truncationBanner(lane) : null;
  const body = element('div', 'transcript', ...(banner ? [banner] : []), buildActivity(activity, run, lane, editor, answer, busy, {
    announce, expandedCodeBlocks, onToggleCodeExpand, now, progress,
  }));
  if (run.id) {
    body.tabIndex = 0;
    body.setAttribute('role', 'region');
    body.setAttribute('aria-label', t('run.laneTranscriptAria', { model: model.label ?? model.id }));
  }
  const hasStream = activity.some(item => item.type === 'output.delta' || item.type === 'agent.completed');
  const hasThinking = activity.some(item => item.type === 'reasoning.summary' && item.text?.trim());
  const completed = lane.status === 'completed';
  if (lane.output?.trim() && (completed || !hasStream)) {
    const response = renderAnswer(lane.output, {
      streaming: false,
      showCopy: true,
      expandedBlocks: expandedCodeBlocks,
      onToggleExpand: onToggleCodeExpand,
      onCopy: announce,
    });
    const title = truncated ? t('run.truncatedResponse') : (completed ? t('run.finalResponse') : t('run.partialResponse'));
    const message = element('div', 'chat-message chat-message-final',
      element('h4', 'response-heading', icon('message'), element('span', '', title),
        copyResponse(lane.output, response, announce)),
      response);
    body.append(message);
  } else if (completed) {
    body.append(element('p', 'subtle', t('run.noTextReturned')));
  } else if (lane.status === 'running' && !hasStream && !hasThinking && !activity.some(item => item.question)) {
    const connected = progress.connected || isLaneConnected(run, lane);
    const activeThinking = progress.hasThinkingHeartbeat;
    const startMs = laneStartedAtMs(run, lane);
    const elapsedMs = startMs !== null ? Math.max(0, now - startMs) : 0;
    const pulse = element('span', activeThinking ? 'status-pulse status-pulse-thought' : 'status-pulse');
    pulse.setAttribute('aria-hidden', 'true');
    const labelText = activeThinking
      ? t('run.reasoningActive')
      : connected ? t('run.connectedThinking') : t('run.connectingProvider');
    const label = element('span', 'chat-status-label reasoning-shimmer', labelText);
    const lastActivityMs = parseTime(progress.lastActivityAt);
    const activityBadge = activeThinking && lastActivityMs !== null
      ? element('span', 'chat-activity-age', formatActivityAge(Math.max(0, now - lastActivityMs)))
      : null;
    if (activityBadge) activityBadge.dataset.activityAt = String(lastActivityMs);
    const tokenText = formatStreamMetrics({ tokens: progress.reasoningTokens ?? progress.outputTokens });
    const metricsBadge = tokenText ? element('span', 'chat-status-metrics', tokenText) : null;
    const timer = element('span', 'chat-elapsed', compactElapsed(elapsedMs));
    if (startMs !== null) timer.dataset.timerStart = String(startMs);
    const meta = (activityBadge || metricsBadge)
      ? element('span', 'chat-status-meta', activityBadge, metricsBadge)
      : null;
    const statusRow = element('div', 'chat-status-row', pulse, label, meta, timer);
    statusRow.dataset.phase = activeThinking || connected ? 'thinking' : 'connecting';
    if (activeThinking) statusRow.dataset.heartbeat = 'active';
    body.append(statusRow);
  }
  article.append(body);
  return article;
}

export function formatEffortValue(effort, fallback) {
  return typeof effort === 'string' && effort ? effortLabel(effort) : effort ?? fallback;
}

function settingsLabels(run, metrics) {
  // A direct lane's final totals keep provider settings on its only step.
  const provenance = metrics.models?.length === 1 && !metrics.failedStep
    ? { ...metrics.models[0], ...metrics } : metrics;
  const settings = provenance.effectiveSettings ?? {};
  const effort = provenance.appliedEffort ?? settings.effort;
  const serviceTier = provenance.requestedServiceTier ?? settings.serviceTier;
  const speed = provenance.requestedSpeed ?? settings.speed;
  const { responseServiceTier, responseSpeed } = provenance;
  const mode = serviceTier || speed
    ? provenance.requestedMode ?? settings.requestedMode ?? provenance.appliedMode ?? settings.mode
    : provenance.appliedMode ?? settings.mode;
  const prefix = run.example ? t('metrics.prefixRecorded') : t('metrics.prefixApplied');
  const modePrefix = !run.example && (serviceTier || speed) ? t('metrics.prefixRequested') : prefix;
  const fallback = run.example ? t('metrics.defaultUnconfirmed') : t('metrics.unconfirmed');
  const responsePrefix = run.example ? t('metrics.responseRecorded') : t('metrics.responseProvider');
  return [
    t('metrics.effortLine', {
      prefix,
      value: formatEffortValue(effort, fallback),
    }),
    t('metrics.modeLine', { prefix: modePrefix, value: modeLabel(mode) ?? fallback }),
    ...(serviceTier ? [t('metrics.requestedServiceTier', { value: serviceTier })] : []),
    ...(serviceTier || responseServiceTier
      ? [t('metrics.responseServiceTier', { prefix: responsePrefix, value: responseServiceTier ?? t('metrics.unconfirmed') })] : []),
    ...(speed ? [t('metrics.requestedSpeed', { value: speed })] : []),
    ...(speed || responseSpeed
      ? [t('metrics.responseSpeed', { prefix: responsePrefix, value: responseSpeed ?? t('metrics.unconfirmed') })] : []),
  ];
}

function laneDetails(run, lane) {
  const metrics = lane.metrics ?? {};
  const { inputTokens, outputTokens, latencyMs, ttftMs, models = [], failedStep, attempts = [] } = metrics;
  const timing = timingText({ activeMs: lane.activeMs, humanWaitMs: lane.humanWaitMs });
  const details = disclosure('usage', t('metrics.usageAndCost'));
  details.dataset.entry = 'usage';
  details.append(element('div', 'metrics',
    metric('clock', t('metrics.wall', { duration: duration(wallMs(lane)) }), t('metrics.laneWallTime')),
    timing && element('span', 'metric', timing),
    metric('clock', t('metrics.latency', { duration: duration(latencyMs) }), t('metrics.modelLatency')),
    metric('clock', t('metrics.firstToken', { duration: duration(ttftMs) }), t('metrics.ttftLegend')),
    metric('usage', t('metrics.inputTokens', { count: formatNumber(inputTokens) }), t('metrics.inputTokensLegend')),
    metric('usage', t('metrics.outputTokens', { count: formatNumber(outputTokens) }), t('metrics.outputTokensLegend')),
    metric('cost', costText(metrics), t('metrics.modelSpend'))));
  details.append(element('p', 'subtle', [
    ...settingsLabels(run, metrics),
    metrics.responseModel && t('metrics.responseModel', { model: metrics.responseModel }),
    laneStopReason(lane) && t('metrics.stopReason', { reason: laneStopReason(lane) }),
    metrics.costBasis ? t('metrics.costBasis', { basis: metrics.costBasis.replaceAll('_', ' ') }) : t('metrics.costBasisUnknown'),
    (metrics.failureKind ?? failedStep?.failureKind) && t('metrics.failure', { kind: metrics.failureKind ?? failedStep.failureKind }),
    ...retryability(metrics.retryable ?? failedStep?.retryable),
  ].filter(Boolean).join(' · ')));

  const content = element('div', 'result-evidence', details);
  if (models.length > 1 || failedStep) {
    const steps = disclosure('branch', t('metrics.routeSteps'));
    steps.dataset.entry = 'steps';
    for (const step of models) steps.append(stepEffect(run, step));
    if (failedStep) steps.append(stepEffect(run, failedStep, true));
    content.append(steps);
  }
  if (attempts.length) {
    const details = disclosure('activity', t('metrics.attempts'), element('span', 'subtle', formatNumber(attempts.length)));
    details.dataset.entry = 'attempts';
    for (const attempt of attempts) details.append(stepEffect(run, attempt));
    content.append(details);
  }
  const reviews = (run.reviews ?? []).filter(item => item.modelId === lane.modelId);
  if (lane.evaluation || reviews.length) content.prepend(evidenceFor(run, lane, reviews));
  return content;
}

function retryability(retryable) {
  return typeof retryable === 'boolean' ? [retryable ? t('metrics.retryable') : t('metrics.notRetryable')] : [];
}

function stepEffect(run, step, failed = false) {
  const settings = step.effectiveSettings ?? {};
  const outcome = { completed: t('status.completed'), failed: t('status.failed'), question: t('metrics.askedQuestion') };
  return element('div', 'review-entry',
    element('strong', '', [step.step && t('metrics.step', { step: step.step }), step.attempt && t('metrics.attempt', { attempt: step.attempt }),
      step.label ?? step.id, failed ? t('status.failed') : outcome[step.outcome]]
      .filter(Boolean).join(' · ')),
    element('p', 'metrics',
      metric('clock', t('metrics.latency', { duration: duration(step.latencyMs) }), t('metrics.modelLatency')),
      metric('cost', costText(step), t('metrics.modelSpend'))),
    element('p', 'subtle', [
      Number.isFinite(step.inputTokens) && t('metrics.inputTokens', { count: formatNumber(step.inputTokens) }),
      Number.isFinite(step.outputTokens) && t('metrics.outputTokens', { count: formatNumber(step.outputTokens) }),
      step.responseModel && t('metrics.responseModel', { model: step.responseModel }),
      ...settingsLabels(run, step),
      step.failureKind && t('metrics.failure', { kind: step.failureKind }),
      ...retryability(step.retryable),
      Number.isFinite(settings.maxTokens) && t('metrics.outputLimit', { count: formatNumber(settings.maxTokens) }),
      Number.isFinite(settings.temperature) && t('metrics.temperature', { value: formatNumber(settings.temperature) }),
      typeof settings.stream === 'boolean' && (settings.stream ? t('metrics.streaming') : t('metrics.buffered')),
    ].filter(Boolean).join(' · ')));
}

export function reviewableAnswers(run) {
  if (isActive(run)) return [];
  return (run.lanes ?? []).filter(lane => lane.status === 'completed' && lane.output?.trim())
    .map(({ modelId, output }) => ({ modelId, output }));
}

function resourcePanel(resources) {
  const details = disclosure('activity', t('resources.title'), element('span', 'subtle',
    t('resources.samples', { count: formatNumber(resources.samples?.length ?? 0) })));
  details.className = 'resources';
  details.dataset.entry = 'resources';
  details.append(element('p', 'subtle', t('resources.disclaimer')));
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

const summaryStates = new WeakMap();
const transcriptScrollStates = new WeakMap();
export const STICKY_SCROLL_THRESHOLD_PX = 32;

export function isNearBottom(element, threshold = STICKY_SCROLL_THRESHOLD_PX) {
  if (!element) return true;
  const { scrollHeight = 0, scrollTop = 0, clientHeight = 0 } = element;
  return scrollHeight - scrollTop - clientHeight <= threshold;
}

function reasoningContainers(transcript) {
  const blocks = transcript?.querySelectorAll?.('.reasoning-block[open]') ?? [];
  if (blocks.length) {
    const items = [];
    for (let i = 0; i < blocks.length; i += 1) {
      const block = blocks[i];
      const content = block.querySelector?.('.reasoning-content');
      if (!content) continue;
      const entry = block.dataset?.entry ?? block.getAttribute?.('data-entry') ?? String(i);
      items.push({ entry, content });
    }
    if (items.length) return items;
  }
  const contents = transcript?.querySelectorAll?.('.reasoning-block[open] .reasoning-content') ?? [];
  return [...contents].map((content, i) => ({
    entry: content.closest?.('.reasoning-block')?.dataset?.entry ?? String(i),
    content,
  }));
}

export function createStickyScrollTracker(threshold = STICKY_SCROLL_THRESHOLD_PX) {
  const stickyByLane = new Map();
  const reasoningStickyByKey = new Map();
  const codeStickyByKey = new Map();
  const codeExpandedByLane = new Map();
  const userToggledDetails = new Map();
  let runId = null;

  function syncRun(nextRunId) {
    if (runId !== nextRunId) {
      runId = nextRunId ?? null;
      stickyByLane.clear();
      reasoningStickyByKey.clear();
      codeStickyByKey.clear();
      codeExpandedByLane.clear();
      userToggledDetails.clear();
    }
  }

  function isSticky(laneId) {
    return stickyByLane.has(laneId) ? stickyByLane.get(laneId) : true;
  }

  function isReasoningSticky(laneId, entry = '0') {
    const key = `${laneId}:${entry}`;
    return reasoningStickyByKey.has(key) ? reasoningStickyByKey.get(key) : true;
  }

  function isCodeSticky(laneId, codeIndex) {
    const key = `${laneId}:${codeIndex}`;
    return codeStickyByKey.has(key) ? codeStickyByKey.get(key) : true;
  }

  function expandedCodes(laneId) {
    if (!codeExpandedByLane.has(laneId)) codeExpandedByLane.set(laneId, new Map());
    return codeExpandedByLane.get(laneId);
  }

  function setCodeExpanded(laneId, codeIndex, expanded) {
    expandedCodes(laneId).set(codeIndex, Boolean(expanded));
  }

  function setDetailToggled(laneId, entry, open) {
    if (!entry) return;
    userToggledDetails.set(`${laneId}:${entry}`, Boolean(open));
  }

  function detailToggle(laneId, entry) {
    if (!entry) return undefined;
    const key = `${laneId}:${entry}`;
    return userToggledDetails.has(key) ? userToggledDetails.get(key) : undefined;
  }

  function capture(laneId, transcript) {
    const previousReasoningScrollTops = new Map();
    const previousCodeScrollTops = new Map();
    if (!transcript) {
      return { previousScrollTop: undefined, previousReasoningScrollTops, previousCodeScrollTops };
    }
    const previousScrollTop = transcript.scrollTop;
    if ((transcript.scrollHeight ?? 0) > (transcript.clientHeight ?? 0)) {
      stickyByLane.set(laneId, isNearBottom(transcript, threshold));
    }
    for (const { entry, content } of reasoningContainers(transcript)) {
      previousReasoningScrollTops.set(entry, content.scrollTop);
      if ((content.scrollHeight ?? 0) > (content.clientHeight ?? 0)) {
        reasoningStickyByKey.set(`${laneId}:${entry}`, isNearBottom(content, threshold));
      }
    }
    const codeBlocks = transcript.querySelectorAll?.('.answer-code') ?? [];
    for (let i = 0; i < codeBlocks.length; i += 1) {
      const block = codeBlocks[i];
      const pre = block.querySelector?.('pre');
      if (!pre) continue;
      const rawIndex = block.dataset?.codeIndex ?? block.getAttribute?.('data-code-index');
      const codeIndex = rawIndex !== undefined && rawIndex !== null ? Number(rawIndex) : i;
      previousCodeScrollTops.set(codeIndex, pre.scrollTop);
      if ((pre.scrollHeight ?? 0) > (pre.clientHeight ?? 0)) {
        codeStickyByKey.set(`${laneId}:${codeIndex}`, isNearBottom(pre, threshold));
      }
    }
    return { previousScrollTop, previousReasoningScrollTops, previousCodeScrollTops };
  }

  function bind(laneId, transcript) {
    if (!stickyByLane.has(laneId)) stickyByLane.set(laneId, true);
    transcript.addEventListener?.('scroll', () => {
      stickyByLane.set(laneId, isNearBottom(transcript, threshold));
    }, { passive: true });
    for (const { entry, content } of reasoningContainers(transcript)) {
      const key = `${laneId}:${entry}`;
      if (!reasoningStickyByKey.has(key)) reasoningStickyByKey.set(key, true);
      content.addEventListener?.('scroll', () => {
        reasoningStickyByKey.set(key, isNearBottom(content, threshold));
      }, { passive: true });
    }
    const codeBlocks = transcript.querySelectorAll?.('.answer-code') ?? [];
    for (let i = 0; i < codeBlocks.length; i += 1) {
      const block = codeBlocks[i];
      const pre = block.querySelector?.('pre');
      if (!pre) continue;
      const rawIndex = block.dataset?.codeIndex ?? block.getAttribute?.('data-code-index');
      const codeIndex = rawIndex !== undefined && rawIndex !== null ? Number(rawIndex) : i;
      const key = `${laneId}:${codeIndex}`;
      if (!codeStickyByKey.has(key)) codeStickyByKey.set(key, true);
      pre.addEventListener?.('scroll', () => {
        codeStickyByKey.set(key, isNearBottom(pre, threshold));
      }, { passive: true });
    }
  }

  function applyReasoningScrolls(laneId, transcript, { follow = false, previousReasoningScrollTops } = {}) {
    for (const { entry, content } of reasoningContainers(transcript)) {
      if (follow && isReasoningSticky(laneId, entry)) {
        content.scrollTop = content.scrollHeight;
      } else if (previousReasoningScrollTops?.has(entry)) {
        content.scrollTop = previousReasoningScrollTops.get(entry);
      }
    }
  }

  function applyCodeScrolls(laneId, transcript, { streaming = false, previousCodeScrollTops } = {}) {
    const codeBlocks = transcript.querySelectorAll?.('.answer-code') ?? [];
    for (let i = 0; i < codeBlocks.length; i += 1) {
      const block = codeBlocks[i];
      const pre = block.querySelector?.('pre');
      if (!pre) continue;
      const rawIndex = block.dataset?.codeIndex ?? block.getAttribute?.('data-code-index');
      const codeIndex = rawIndex !== undefined && rawIndex !== null ? Number(rawIndex) : i;
      if (streaming && isCodeSticky(laneId, codeIndex)) {
        pre.scrollTop = pre.scrollHeight;
      } else if (previousCodeScrollTops?.has(codeIndex)) {
        pre.scrollTop = previousCodeScrollTops.get(codeIndex);
      }
    }
  }

  function apply(laneId, transcript, previousScrollTop, {
    follow = true, streaming = false, previousCodeScrollTops, previousReasoningScrollTops,
  } = {}) {
    const syncContainers = () => {
      if (transcript.isConnected === false) return;
      if (follow && isSticky(laneId)) {
        transcript.scrollTop = transcript.scrollHeight;
      } else if (typeof previousScrollTop === 'number') {
        transcript.scrollTop = previousScrollTop;
      }
      applyReasoningScrolls(laneId, transcript, { follow, previousReasoningScrollTops });
      applyCodeScrolls(laneId, transcript, { streaming, previousCodeScrollTops });
    };
    syncContainers();
    if ((follow || streaming) && typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(syncContainers);
    }
  }

  return {
    syncRun, isSticky, isReasoningSticky, isCodeSticky, expandedCodes, setCodeExpanded,
    setDetailToggled, detailToggle, capture, bind, apply,
  };
}

function scrollTrackerFor(lanes) {
  let tracker = transcriptScrollStates.get(lanes);
  if (!tracker) {
    tracker = createStickyScrollTracker();
    transcriptScrollStates.set(lanes, tracker);
  }
  return tracker;
}

function reviewControl(node, key) {
  node.dataset.reviewControl = key;
  return node;
}

function rememberDisclosures(root, expanded) {
  for (const details of root.querySelectorAll('details[data-entry]')) {
    expanded.set(details.dataset.entry, details.open);
  }
}

function restoreDisclosures(root, expanded) {
  for (const details of root.querySelectorAll('details[data-entry]')) {
    if (expanded.has(details.dataset.entry)) details.open = expanded.get(details.dataset.entry);
  }
}

function inlineReview(run, lane, criteria, state, draft, saveReview) {
  const form = element('form', 'inline-review');
  const progress = element('span', 'subtle review-progress');
  const error = element('p', 'review-error');
  error.setAttribute('role', 'alert');
  const status = element('p', 'subtle review-status');
  status.setAttribute('role', 'status');
  const submit = reviewControl(element('button', 'primary', icon('check'), t('review.saveReview')), 'save');
  submit.type = 'submit';
  const alias = reviewControl(element('input'), 'alias');
  Object.assign(alias, {
    name: 'reviewer', value: draft.alias, required: true,
    autocomplete: 'off', placeholder: t('review.nameOrAlias'),
  });
  const refresh = () => {
    progress.textContent = t('review.progress', { done: draft.ratings.size, total: criteria.length });
    error.textContent = draft.error;
    status.textContent = draft.status;
    submit.setAttribute('aria-disabled', String(state.saving));
  };
  state.refreshForm = refresh;
  const edited = () => {
    draft.error = draft.status = '';
    refresh();
  };
  alias.addEventListener('input', () => {
    draft.alias = alias.value;
    alias.setCustomValidity('');
    edited();
  });
  form.append(element('header', 'review-heading', element('h3', '', t('review.yourScore')), progress),
    element('p', 'subtle rating-guide', t('review.ratingGuide')));

  const labels = getRatingLabels();
  for (const criterion of criteria) {
    const { id, description, label = id } = criterion;
    const group = element('fieldset', 'criterion-review');
    group.append(element('legend', 'sr-only', label));
    const name = element('span', 'criterion-name', label);
    name.setAttribute('aria-hidden', 'true');
    const choices = element('div', 'rating-field');
    for (const [index, rating] of labels.entries()) {
      const value = index + 1;
      const radio = reviewControl(element('input', 'sr-only'), `rating:${id}:${value}`);
      Object.assign(radio, {
        type: 'radio', name: `rating:${id}`, value: String(value), required: true,
        checked: draft.ratings.get(id) === value,
      });
      radio.setAttribute('aria-label', t('review.ratingAria', { value, label: rating }));
      radio.addEventListener('change', () => {
        draft.ratings.set(id, value);
        edited();
      });
      const option = element('label', 'rating-option', radio, element('span', '', String(value)));
      option.title = t('review.ratingAria', { value, label: rating });
      choices.append(option);
    }
    const textarea = reviewControl(element('textarea'), `note:${id}`);
    Object.assign(textarea, { rows: 2, value: draft.notes.get(id) ?? '', placeholder: t('review.notePlaceholder') });
    textarea.setAttribute('aria-label', t('review.noteFor', { label }));
    textarea.addEventListener('input', () => {
      draft.notes.set(id, textarea.value);
      edited();
    });
    const note = element('details', 'criterion-note',
      reviewControl(element('summary', '', icon('edit'), t('review.note')), `note-toggle:${id}`), textarea);
    note.dataset.entry = `note:${id}`;
    note.querySelector('summary').setAttribute('aria-label', t('review.noteFor', { label }));
    const guidance = description && element('p', 'subtle criterion-description', description);
    if (guidance) {
      guidance.id = `rating-description-${encodeURIComponent(id.toWellFormed())}`;
      group.setAttribute('aria-describedby', guidance.id);
    }
    group.append(name, choices, guidance, note);
    form.append(group);
  }
  form.append(element('label', 'field reviewer-alias', t('review.reviewerAlias'), alias),
    error, status, element('div', 'review-actions', submit));

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (state.saving) return;
    const reviewer = alias.value.trim();
    if (!reviewer) {
      alias.setCustomValidity(t('review.enterAlias'));
      alias.reportValidity();
      return;
    }
    if (criteria.some(({ id }) => !draft.ratings.has(id))) return;
    const ratings = Object.fromEntries(draft.ratings);
    const notes = Object.fromEntries([...draft.notes].map(([id, value]) => [id, value.trim()]).filter(([, note]) => note));
    state.saving = true;
    draft.error = draft.status = '';
    refresh();
    try {
      await saveReview(run, { modelId: lane.modelId, reviewer, ratings, ...(Object.keys(notes).length && { notes }), blind: false });
      draft.status = t('review.saved');
    } catch (error) {
      draft.error = error instanceof Error ? error.message : t('review.saveError');
    } finally {
      state.saving = false;
      state.refreshForm?.();
    }
  });
  refresh();
  return form;
}

function activeTime(lane) {
  if (Number.isFinite(lane.activeMs)) return duration(lane.activeMs);
  const wall = wallMs(lane);
  return Number.isFinite(wall) ? t('summary.wallSuffix', { duration: duration(wall) }) : duration(wall);
}

function compactCost(metrics) {
  if (Number.isFinite(metrics?.costUsd)) return money(metrics.costUsd);
  if (Number.isFinite(metrics?.knownCostUsd)) return t('summary.knownSuffix', { money: money(metrics.knownCostUsd) });
  return formatNumber(null);
}

function scoreColumn(score) {
  return Number.isFinite(score) ? `${formatNumber(score)}/100` : '—';
}

function summaryLink(label, panel) {
  const link = reviewControl(element('a', '', label), `jump:${panel.id}`);
  link.href = `#${panel.id}`;
  panel.tabIndex = -1;
  panel.setAttribute('aria-label', label);
  reviewControl(panel, panel.id);
  link.addEventListener('click', event => {
    event.preventDefault();
    panel.focus({ preventScroll: true });
    panel.scrollIntoView({ block: 'start' });
  });
  return link;
}

function benchmark(run, modelFor, review, saveReview, state, callbacks = {}) {
  const rows = rankedLanes(run);
  if (!rows.some(lane => lane.modelId === state.selectedId)) {
    state.selectedId = rows.find(lane => lane.output?.trim())?.modelId ?? rows[0]?.modelId;
  }
  const { wall, tokens, costUsd, knownCostUsd, costBasis, partialSpend, costPerCleanPass, firstPassCleanCount, firstPassUnknownCount } = runTotals(run);
  const totals = disclosure('usage', t('summary.runTotals'));
  totals.dataset.entry = 'run-totals';
  totals.append(element('div', 'metrics',
    metric('clock', wall, t('summary.wallTime')),
    metric('usage', t('summary.tokensValue', { count: tokens }), t('summary.totalTokens')),
    metric('cost', costText({ costUsd, knownCostUsd, costBasis }), partialSpend ? t('summary.knownSpendSubtotal') : t('summary.modelCost')),
    metric('check', t('summary.cleanValue', { count: firstPassCleanCount }), t('summary.firstPassCleanAnswers')),
    Number.isFinite(costPerCleanPass) && metric('cost', money(costPerCleanPass), t('summary.costPerCleanFirstPass')),
    firstPassUnknownCount > 0 && element('small', 'subtle',
      tp('summary.firstPassUnknown', firstPassUnknownCount))));
  const summary = disclosure('chart', t('summary.title'), element('span', 'subtle summary-spend',
    partialSpend ? t('summary.knownSpend', { money: money(knownCostUsd) }) : Number.isFinite(costUsd) && t('summary.totalSpend', { money: money(costUsd) })));
  summary.className = 'review-summary';
  summary.open = state.open;
  reviewControl(summary.querySelector('summary'), 'summary');
  const product = element('section', 'final-product-panel');
  product.id = 'summary-product';
  const assessor = element('section', 'review-panel');
  assessor.id = 'summary-score';
  const scoreLink = summaryLink(t('summary.colYourScore'), assessor);
  const evidence = element('div', 'selected-evidence');
  const liveStatus = element('span', 'sr-only');
  liveStatus.setAttribute('role', 'status');
  const table = element('table', 'benchmark-table');
  table.setAttribute('aria-label', run.example ? t('summary.simulatedScoresAria') : t('summary.scoresAria'));
  const note = run.example && element('p', 'subtle benchmark-note', creativeBriefs.some(brief => brief.id === run.scenario?.id)
    ? t('summary.noteCreative')
    : t('summary.noteSimulated'));
  if (note) {
    note.id = 'benchmark-note';
    table.setAttribute('aria-describedby', note.id);
  }
  const head = element('tr', '');
  const measures = [
    [t('summary.colActiveWall'), activeTime],
    [t('summary.colTokens'), ({ metrics }) => formatNumber(sumIfKnown([metrics?.inputTokens, metrics?.outputTokens]))],
    [t('summary.colCost'), ({ metrics }) => compactCost(metrics)],
  ];
  for (const label of [t('summary.colModel'), t('summary.colAuto'), t('summary.colYourScore'), ...measures.map(([label]) => label)]) {
    const column = element('th', '', label);
    column.scope = 'col';
    head.append(column);
  }
  const tbody = element('tbody', '');
  const scroller = reviewControl(element('div', 'table-scroll', table), 'comparison');
  scroller.tabIndex = 0;
  scroller.setAttribute('role', 'region');
  scroller.setAttribute('aria-label', t('summary.scoreComparisonAria'));

  function showSelection() {
    const lane = rows.find(item => item.modelId === state.selectedId);
    if (!lane) return;
    const model = modelFor(lane.modelId);
    const response = finalProduct(run, lane) ?? (lane.output?.trim()
      ? renderAnswer(lane.output) : element('p', 'subtle', t('run.noTextReturned')));
    const source = response.querySelector('.product-source');
    if (source) {
      source.dataset.entry = 'product-source';
      reviewControl(source.querySelector('summary'), 'product-source');
    }
    const banner = truncationBanner(lane);
    product.replaceChildren(element('h3', '', t('summary.finalProduct')),
      element('p', 'product-model', modelName(model)),
      ...(banner ? [banner] : []),
      response);
    evidence.replaceChildren(laneDetails(run, lane));
    for (const details of evidence.querySelectorAll('details')) {
      reviewControl(details.querySelector('summary'), details.dataset.entry);
    }
    const criteria = run.scenario?.reviewCriteria ?? [];
    state.refreshForm = null;
    if (saveReview && criteria.length && lane.status === 'completed' && lane.output?.trim()) {
      assessor.replaceChildren(inlineReview(run, lane, criteria, state, modelDraft(state, lane.modelId), saveReview));
    } else {
      assessor.replaceChildren();
    }
    assessor.hidden = !assessor.childElementCount;
    scoreLink.hidden = assessor.hidden;
    const { expanded } = modelDraft(state, lane.modelId);
    for (const panel of [product, evidence, assessor]) restoreDisclosures(panel, expanded);
    for (const button of tbody.querySelectorAll('button[data-model-id]')) {
      const chosen = button.dataset.modelId === lane.modelId;
      button.setAttribute('aria-pressed', String(chosen));
      button.closest('tr').classList.toggle('selected', chosen);
    }
  }

  for (const lane of rows) {
    const model = modelFor(lane.modelId);
    const notice = truncationNotice(lane);
    const pick = reviewControl(element('button', 'benchmark-model', modelName(model),
      notice && element('span', 'truncation-badge', notice.label)), `model:${lane.modelId}`);
    pick.dataset.modelId = lane.modelId;
    pick.type = 'button';
    const modelCell = element('th', '', pick);
    modelCell.scope = 'row';
    const auto = element('td', 'score auto-score', scoreColumn(lane.evaluation?.score));
    const reviewer = element('td', 'score reviewer-score', scoreColumn(lane.reviewedScore));
    const row = element('tr', '', modelCell, auto, reviewer);
    for (const [label, value] of measures) {
      const caption = element('span', 'measure-label', label);
      caption.setAttribute('aria-hidden', 'true');
      row.append(element('td', 'measure', caption, value(lane)));
    }
    row.addEventListener('click', () => {
      if (state.selectedId === lane.modelId) return;
      const { expanded } = modelDraft(state, state.selectedId);
      for (const panel of [product, evidence, assessor]) rememberDisclosures(panel, expanded);
      state.selectedId = lane.modelId;
      showSelection();
      liveStatus.textContent = t('summary.showingProduct', { model: model.label ?? model.id });
      callbacks.onBenchmarkModelSelect?.(lane.modelId);
    });
    tbody.append(row);
  }
  table.append(element('thead', '', head), tbody);
  showSelection();

  const answers = reviewableAnswers(run);
  const blind = answers.length && action(t('summary.startBlindReview'), 'edit', () => review(answers));
  if (blind) reviewControl(blind, 'blind-review');
  const comparison = element('section', 'benchmark-comparison',
    element('div', 'benchmark-heading', element('h3', '', t('summary.benchmark'))),
    rows.length ? scroller : element('p', 'subtle', t('summary.noModelResults')),
    note, evidence, totals, run.resources && resourcePanel(run.resources),
    blind && element('div', 'answer-review', blind));
  comparison.id = 'summary-benchmark';
  const navigation = element('nav', 'summary-nav',
    summaryLink(t('summary.benchmark'), comparison), summaryLink(t('summary.finalProduct'), product), scoreLink);
  navigation.setAttribute('aria-label', t('summary.sectionsAria'));
  navigation.hidden = !rows.length;
  const content = element('div', 'review-workspace', navigation, comparison, product, assessor, liveStatus);
  if (!rows.length) product.hidden = assessor.hidden = true;
  summary.append(content);
  return summary;
}

function modelDraft(state, id) {
  if (!state.drafts.has(id)) {
    state.drafts.set(id, { alias: '', ratings: new Map(), notes: new Map(), expanded: new Map(), error: '', status: '' });
  }
  return state.drafts.get(id);
}

function preserveChatScroll(summary, lanes, state, onSummaryToggle) {
  const toggle = summary.querySelector('summary');
  let positions;
  toggle.addEventListener('click', () => {
    positions = [...lanes.querySelectorAll('.transcript')].map(transcript => transcript.scrollTop);
  });
  summary.addEventListener('toggle', () => {
    state.open = summary.open;
    onSummaryToggle?.(summary.open);
    if (!positions) return;
    const transcripts = [...lanes.querySelectorAll('.transcript')];
    if (summary.open) {
      for (const [index, transcript] of transcripts.entries()) {
        const saved = state.chatScroll?.[index];
        if (saved && positions[index] === saved.collapsed) transcript.scrollTop = saved.open;
      }
      state.chatScroll = null;
    } else {
      state.chatScroll = transcripts.map((transcript, index) => ({
        open: positions[index], collapsed: transcript.scrollTop,
      }));
    }
    positions = null;
  });
}

function showBenchmark(panel, run, modelFor, review, saveReview, lanes, options = {}) {
  const { selectedModelId, summaryOpen, onBenchmarkModelSelect, onBenchmarkSummaryToggle } = options;
  const state = summaryStates.get(panel);
  const previous = panel.querySelector('.review-summary');
  panel.hidden = !run || isActive(run);
  if (panel.hidden) {
    panel.replaceChildren();
    summaryStates.delete(panel);
    return;
  }
  const sameRun = state?.runId === run.id;
  const current = sameRun ? state : { runId: run.id, open: true, drafts: new Map(), saving: false, expanded: new Map() };
  summaryStates.set(panel, current);
  const active = sameRun && panel.contains(document.activeElement) ? document.activeElement : null;
  const control = active?.dataset.reviewControl;
  const scroll = sameRun && previous ? previous.querySelector('.table-scroll')?.scrollLeft ?? 0 : 0;
  if (sameRun && previous) {
    current.open = previous.open;
    const { expanded } = modelDraft(current, current.selectedId);
    for (const root of previous.querySelectorAll('.final-product-panel, .selected-evidence, .review-panel')) {
      rememberDisclosures(root, expanded);
    }
    for (const details of previous.querySelectorAll('.benchmark-comparison > details[data-entry]')) {
      current.expanded.set(details.dataset.entry, details.open);
    }
  }
  if (selectedModelId) current.selectedId = selectedModelId;
  if (typeof summaryOpen === 'boolean') current.open = summaryOpen;
  const summary = benchmark(run, modelFor, review, saveReview, current, { onBenchmarkModelSelect });
  preserveChatScroll(summary, lanes, current, onBenchmarkSummaryToggle);
  for (const details of summary.querySelectorAll('.benchmark-comparison > details[data-entry]')) {
    if (current.expanded.has(details.dataset.entry)) details.open = current.expanded.get(details.dataset.entry);
  }
  panel.replaceChildren(summary);
  const scroller = summary.querySelector('.table-scroll');
  if (scroller) scroller.scrollLeft = scroll;
  if (control) {
    const replacement = [...summary.querySelectorAll('[data-review-control]')]
      .find(node => node.dataset.reviewControl === control);
    replacement?.focus({ preventScroll: true });
    if (active.selectionStart != null) replacement?.setSelectionRange?.(active.selectionStart, active.selectionEnd);
  }
}

export function showRun({
  run, selected, modelFor, lanes, benchmarkPanel, review, saveReview, announce, editor, answer, busy,
  selectedModelId, summaryOpen, onBenchmarkModelSelect, onBenchmarkSummaryToggle, onRetryLane, retryingLanes,
}) {
  const snapshot = run || { lanes: selected.map(modelId => ({ modelId, status: 'ready' })) };
  const sameRun = run && lanes.dataset.run === run.id;
  const scrollTracker = scrollTrackerFor(lanes);
  scrollTracker.syncRun(run?.id ?? null);
  const benchmarkOptions = { selectedModelId, summaryOpen, onBenchmarkModelSelect, onBenchmarkSummaryToggle };
  if (sameRun && !isActive(run) && lanes.closest('main')?.hidden) {
    showBenchmark(benchmarkPanel, run, modelFor, review, saveReview, lanes, benchmarkOptions);
    return;
  }
  const questionFocus = sameRun ? editor.capture(lanes) : null;
  editor.sync(run);
  const previous = new Map([...lanes.children].map(node => [node.dataset.lane, node]));
  const fragment = document.createDocumentFragment();
  const scrollTargets = [];
  let focus;
  for (const lane of snapshot.lanes) {
    const model = modelFor(lane.modelId);
    const node = buildLane(snapshot, lane, model, announce, editor, answer, busy, {
      expandedCodeBlocks: scrollTracker.expandedCodes(lane.modelId),
      onToggleCodeExpand: (codeIndex, expanded) => scrollTracker.setCodeExpanded(lane.modelId, codeIndex, expanded),
      onRetryLane,
      retryingLanes,
    });
    const transcript = node.querySelector('.transcript');
    const old = previous.get(lane.modelId);
    let previousScrollTop;
    let previousReasoningScrollTops = new Map();
    let previousCodeScrollTops = new Map();
    if (sameRun && old) {
      const previousTranscript = old.querySelector('.transcript');
      ({
        previousScrollTop,
        previousReasoningScrollTops,
        previousCodeScrollTops,
      } = scrollTracker.capture(lane.modelId, previousTranscript));
      if (previousTranscript === document.activeElement) focus = transcript;
      if (questionFocus && old.contains(document.activeElement)) focus = transcript;
      if (old.querySelector('.copy-response') === document.activeElement) {
        focus = node.querySelector('.copy-response') ?? transcript;
      }
      const expanded = new Map([...old.querySelectorAll('details')].map(d => [d.dataset.entry, d.open]));
      const active = old.contains(document.activeElement) ? document.activeElement.closest('details')?.dataset.entry : null;
      for (const details of node.querySelectorAll('details')) {
        const entry = details.dataset.entry;
        const userChoice = scrollTracker.detailToggle(lane.modelId, entry);
        if (userChoice !== undefined) {
          details.open = userChoice;
        } else if (details.dataset.type !== 'reasoning.summary' && expanded.has(entry)) {
          details.open = expanded.get(entry);
        }
        if (entry === active) focus = details.querySelector('summary');
      }
    }
    for (const details of node.querySelectorAll('details[data-entry]')) {
      const summary = details.querySelector(':scope > summary') ?? details.querySelector('summary');
      summary?.addEventListener('click', () => {
        scrollTracker.setDetailToggled(lane.modelId, details.dataset.entry, !details.open);
      });
    }
    if (transcript) {
      scrollTracker.bind(lane.modelId, transcript);
      scrollTargets.push([
        lane.modelId, transcript, previousScrollTop, lane.status === 'running',
        previousCodeScrollTops, previousReasoningScrollTops,
      ]);
    }
    fragment.append(node);
  }
  if (!run) {
    for (const lane of fragment.children) {
      lane.querySelector('.transcript').append(element('p', 'subtle',
        t('run.emptyTranscript')));
    }
  }
  if (!snapshot.lanes.length) fragment.append(element('p', 'empty', t('run.selectOneModel')));
  lanes.dataset.run = run?.id ?? '';
  const left = lanes.scrollLeft;
  lanes.replaceChildren(fragment);
  showBenchmark(benchmarkPanel, run, modelFor, review, saveReview, lanes, benchmarkOptions);
  lanes.scrollLeft = sameRun ? left : 0;
  const follow = Boolean(run && (isActive(run) || sameRun));
  for (const [laneId, transcript, previousScrollTop, streaming, previousCodeScrollTops, previousReasoningScrollTops] of scrollTargets) {
    scrollTracker.apply(laneId, transcript, previousScrollTop, {
      follow, streaming, previousCodeScrollTops, previousReasoningScrollTops,
    });
  }
  focus?.focus({ preventScroll: true });
  editor.restore(lanes, questionFocus);
}
