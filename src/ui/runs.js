import { metricNumber } from '../scenarios/common.js';
import { formatCurrencyIntl, formatNumberIntl, t } from './i18n.js';

// View data is always derived from one server snapshot, including its recorded criteria.
export function getRatingLabels() {
  return [t('rating.1'), t('rating.2'), t('rating.3'), t('rating.4'), t('rating.5')];
}

export function modeLabel(value) {
  if (value === 'fast') return t('mode.fast');
  if (value === 'ultrafast') return t('mode.ultrafast');
  if (value === 'ultracode') return t('mode.ultracode');
  return value;
}

export const isActive = run => ['queued', 'running'].includes(run?.status);
export const laneScore = lane => lane.reviewedScore ?? lane.evaluation?.score ?? null;
export const formatNumber = value => formatNumberIntl(value, { maximumFractionDigits: 2 });

const TRUNCATION_STOP_REASONS = new Set([
  'max_tokens',
  'max_output_tokens',
  'incomplete',
  'length',
  'MAX_TOKENS',
]);

export function laneStopReason(lane) {
  return lane?.stopReason
    ?? lane?.metrics?.stopReason
    ?? lane?.metrics?.models?.at(-1)?.stopReason
    ?? null;
}

export function isLaneTruncated(lane) {
  if (lane?.truncated === true || lane?.metrics?.truncated === true) return true;
  const reason = laneStopReason(lane);
  return typeof reason === 'string' && TRUNCATION_STOP_REASONS.has(reason);
}

export function isLaneRetryable(lane) {
  if (!lane) return false;
  if (lane.status === 'failed' || lane.status === 'cancelled') return true;
  return lane.status === 'completed' && isLaneTruncated(lane);
}

export function retryableLanes(run) {
  return (run?.lanes ?? []).filter(isLaneRetryable);
}

export function hasRetryableLanes(run) {
  if (!run || isActive(run)) return false;
  if (['failed', 'partial', 'cancelled'].includes(run.status)) return true;
  if (run.hasTruncated === true) return true;
  return retryableLanes(run).length > 0;
}

export function isUnclosedDeliverable(output) {
  if (typeof output !== 'string' || !output.trim()) return false;
  const hasHtmlStart = /<!doctype\s+html|<html(?:\s|>)/i.test(output);
  const hasHtmlEnd = /<\/html\s*>/i.test(output);
  if (hasHtmlStart && !hasHtmlEnd) return true;
  const hasSvgStart = /<svg(?:\s|>)/i.test(output);
  const hasSvgEnd = /<\/svg\s*>/i.test(output);
  if (hasSvgStart && !hasSvgEnd) return true;
  const fences = output.match(/^ {0,3}(?:`{3,}|~{3,})/gm);
  return Boolean(fences && fences.length % 2 === 1);
}

export function truncationNotice(lane) {
  if (!isLaneTruncated(lane)) return null;
  const reason = laneStopReason(lane) ?? 'max_tokens';
  const label = t('status.truncatedReason', { reason });
  const outputTokens = metricNumber(lane?.metrics, 'outputTokens');
  const maxTokens = metricNumber(lane?.metrics?.effectiveSettings, 'maxTokens')
    ?? metricNumber(lane?.metrics?.models?.at(-1)?.effectiveSettings, 'maxTokens');
  const unclosed = isUnclosedDeliverable(lane?.output);
  const tokenPart = outputTokens !== null && maxTokens !== null
    ? t('truncation.stoppedBoth', { outputTokens: formatNumber(outputTokens), maxTokens: formatNumber(maxTokens) })
    : outputTokens !== null
      ? t('truncation.stoppedOutput', { outputTokens: formatNumber(outputTokens) })
      : maxTokens !== null
        ? t('truncation.stoppedMax', { maxTokens: formatNumber(maxTokens) })
        : t('truncation.stoppedDefault');
  const detail = unclosed
    ? `${tokenPart} ${t('truncation.unclosedSuffix')}`
    : `${tokenPart} ${t('truncation.genericSuffix')}`;
  return { label, detail, reason, outputTokens, maxTokens, unclosedDeliverable: unclosed };
}

export function duration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${formatNumber(ms)} ms`;
  if (ms < 60_000) return `${formatNumber(ms / 1000)} s`;
  return `${Math.floor(ms / 60_000)}m ${Math.floor(ms / 1000) % 60}s`;
}

export function compactElapsed(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '0s';
  const totalSeconds = Math.floor(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = String(totalSeconds % 60).padStart(2, '0');
  return `${minutes}m ${seconds}s`;
}

export function wallMs(record, now = Date.now()) {
  if (Number.isFinite(record?.wallMs) && record.wallMs >= 0) return record.wallMs;
  if (Number.isFinite(record?.elapsedMs) && record.elapsedMs >= 0) return record.elapsedMs;
  const start = Date.parse(record?.startedAt);
  if (!Number.isFinite(start)) return null;
  const finish = Date.parse(record?.finishedAt);
  const end = Number.isFinite(finish) ? finish : now;
  return Math.max(0, end - start);
}

export function money(usd) {
  if (!Number.isFinite(usd)) return '—';
  if (usd > 0 && usd < .000001) return '<$0.000001';
  return formatCurrencyIntl(usd, 'USD', { maximumFractionDigits: 6 });
}

export function costText(metrics = {}) {
  const cost = metricNumber(metrics, 'costUsd');
  const known = metricNumber(metrics, 'knownCostUsd');
  const basis = metrics?.costBasis === 'gateway_reported' ? t('metrics.costReported')
    : metrics?.costBasis === 'tariff_estimate' ? t('metrics.costTariff')
      : metrics?.costBasis === 'mixed' ? t('metrics.costMixed') : '';
  if (cost !== null) return `${money(cost)}${basis ? ` · ${basis}` : ''}`;
  if (known !== null) return `${t('metrics.knownSpendSubtotal', { money: money(known) })}${basis ? ` · ${basis}` : ''}`;
  return t('metrics.costUnknown');
}

export function sumIfKnown(items) {
  return items.length && items.every(Number.isFinite) ? items.reduce((a, b) => a + b, 0) : null;
}

export function firstPassClean(run, lane) {
  if (lane.status === 'failed' || lane.status === 'cancelled') return false;
  if (lane.status && lane.status !== 'completed') return null;
  if (run.events?.some(event => event.laneId === lane.modelId && event.type === 'lane.retried')) return false;
  return lane.evaluation?.firstPassClean ?? null;
}

function rankTier(run, lane) {
  if (firstPassClean(run, lane) === true) return 3;
  if (lane.evaluation?.gatePassed === true) return 2;
  if (lane.evaluation?.gatePassed === false || ['failed', 'cancelled'].includes(lane.status)) return 0;
  return 1;
}

function sharedScore(lane, weights) {
  const { quality, coverage } = lane.evaluation?.dimensions ?? {};
  if (!weights || !Number.isFinite(quality) || !Number.isFinite(coverage)) return -1;
  return (quality * weights.quality + coverage * weights.coverage) / (weights.quality + weights.coverage);
}

export function rankedLanes(run) {
  const groups = Map.groupBy(run.lanes, lane => rankTier(run, lane));
  return [3, 2, 1, 0].flatMap(tier => {
    const lanes = groups.get(tier) ?? [];
    const bases = new Set(lanes.filter(lane => laneScore(lane) !== null)
      .map(lane => Number.isFinite(lane.reviewedScore) ? 'reviewed' : lane.evaluation?.scoreBasis));
    const comparable = bases.size <= 1;
    const score = lane => comparable ? laneScore(lane) ?? -1 : sharedScore(lane, run.scenario?.weights);
    return lanes.sort((a, b) => score(b) - score(a));
  });
}

export function checkSummary(evaluation) {
  const checks = [...(evaluation?.checks ?? []), ...(evaluation?.manualChecks ?? [])];
  if (!checks.length) return '—';
  const reviewed = checks.filter(check => typeof check.passed === 'boolean');
  if (!reviewed.length) return t('evidence.manualReview');
  const passed = reviewed.filter(check => check.passed).length;
  const pending = checks.length - reviewed.length;
  return pending
    ? t('evidence.checksSummaryPending', { passed, reviewed: reviewed.length, pending })
    : t('evidence.checksSummary', { passed, reviewed: reviewed.length });
}

export function runTotals(run) {
  const metrics = run.lanes.map(lane => lane.metrics);
  const finalMetrics = run.lanes.map(lane => ['queued', 'running'].includes(lane.status) ? null : lane.metrics);
  const costUsd = sumIfKnown(finalMetrics.map(usage => metricNumber(usage, 'costUsd')));
  const knownCosts = metrics.flatMap(usage => {
    const direct = metricNumber(usage, 'costUsd') ?? metricNumber(usage, 'knownCostUsd');
    if (direct !== null) return [{ amount: direct, basis: usage.costBasis }];
    const steps = Array.isArray(usage?.models) ? usage.models : [];
    return steps.map(step => ({ amount: metricNumber(step, 'costUsd'), basis: step?.costBasis }))
      .filter(({ amount }) => amount !== null);
  });
  const knownCostUsd = sumIfKnown(knownCosts.map(({ amount }) => amount));
  const bases = new Set(knownCosts.map(({ basis }) => basis).filter(Boolean));
  const costBasis = bases.size > 1 ? 'mixed' : bases.values().next().value ?? null;
  const firstPasses = run.lanes.map(lane => firstPassClean(run, lane));
  const firstPassCleanCount = firstPasses.filter(clean => clean === true).length;
  return {
    wall: duration(wallMs(run)),
    tokens: formatNumber(sumIfKnown(finalMetrics.flatMap(m => [metricNumber(m, 'inputTokens'), metricNumber(m, 'outputTokens')]))),
    cost: money(costUsd),
    costUsd,
    knownCostUsd,
    costBasis,
    partialSpend: costUsd === null && knownCostUsd !== null,
    firstPassCleanCount,
    firstPassUnknownCount: firstPasses.filter(clean => clean === null).length,
    costPerCleanPass: costUsd !== null && firstPassCleanCount > 0 ? costUsd / firstPassCleanCount : null,
  };
}

export function runSpendText(run) {
  const totals = runTotals(run);
  return totals.partialSpend ? costText(totals) : t('metrics.spend', { cost: costText(totals) });
}

export function settingsFrom(fields) {
  const settings = {};
  for (const name of ['temperature', 'maxTokens', 'effort', 'mode', 'deadlineMs', 'timeoutMs', 'maxCostUsd']) {
    const value = String(fields.get(name) ?? '').trim();
    if (value) settings[name] = name === 'effort' || name === 'mode' ? value : Number(value);
  }
  return settings;
}

export function requestBody(scenario, anchorUtc, modelIds, prompt, settings, questionMode) {
  return {
    scenarioId: scenario.id, scenarioVersion: scenario.version, anchorUtc,
    modelIds: [...modelIds], prompt, settings: { ...settings },
    ...(scenario.partIds && { partIds: [...scenario.partIds] }),
    ...(questionMode !== undefined && { questionMode }),
  };
}

export function modelIcon(model) {
  if (model.steps?.length) return 'branch';
  const name = [model.provider, model.id, model.label].join(' ').toLowerCase();
  if (/anthropic|claude|opus|sonnet/.test(name)) return 'anthropic';
  if (/openai|gpt|astra/.test(name)) return 'openai';
  if (/google|gemini|helium|neon/.test(name)) return 'google';
  return 'model';
}

function formatJson(text) {
  if (!/^\s*[\[{]/.test(text)) return null;
  try {
    JSON.parse(text);
  } catch {
    return null;
  }

  // Change spacing between tokens without reserialising numbers, strings or keys.
  const tokens = text.match(/"(?:\\.|[^"\\])*"|[{}\[\],:]|[^\s{}\[\],:"]+/g);
  const parts = [];
  let depth = 0;
  let previous;
  for (const token of tokens) {
    const opens = token === '{' || token === '[';
    const closes = token === '}' || token === ']';
    const afterOpen = previous === '{' || previous === '[';
    if (closes) depth--;
    if ((closes && !afterOpen) || (afterOpen && !closes) || previous === ',') {
      parts.push('\n', '  '.repeat(depth));
    } else if (previous === ':') {
      parts.push(' ');
    }
    parts.push(token);
    if (opens) depth++;
    previous = token;
  }
  return parts.join('');
}

export function answerBlocks(text) {
  const json = formatJson(text);
  if (json !== null) return [{ kind: 'code', language: 'json', text: json }];

  const blocks = [];
  let start = 0;
  let fence;
  for (const { 0: line, index } of text.matchAll(/[^\r\n]*(?:\r\n?|\n)|[^\r\n]+$/g)) {
    const marker = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)/.exec(line);
    if (!marker) continue;
    const [, delimiter, info] = marker;
    if (fence) {
      if (delimiter[0] !== fence.delimiter[0] || delimiter.length < fence.delimiter.length || info.trim()) continue;
      const code = text.slice(start, index);
      blocks.push({
        kind: 'code', language: fence.language,
        text: fence.language === 'json' ? formatJson(code) ?? code : code,
      });
      fence = null;
    } else {
      if (delimiter[0] === '`' && info.includes('`')) continue;
      if (index > start) blocks.push({ kind: 'prose', text: text.slice(start, index) });
      const language = info.trim().split(/\s+/, 1)[0];
      fence = { delimiter, language: /^[\w+#.-]+$/.test(language) ? language.toLowerCase() : '' };
    }
    start = index + line.length;
  }
  if (fence) blocks.push({ kind: 'code', language: fence.language, text: text.slice(start) });
  else if (start < text.length) blocks.push({ kind: 'prose', text: text.slice(start) });
  return blocks;
}

const eventIcons = {
  'lane.queued': 'clock',
  'lane.started': 'run',
  'lane.retried': 'reset',
  'lane.retrying': 'reset',
  'lane.failed': 'error',
  'lane.cancelled': 'stop',
  'agent.started': 'agent',
  'agent.completed': 'branch',
  'agent.failed': 'error',
  'plan.created': 'task',
  'reasoning.summary': 'thought',
  'tool.called': 'tool',
  'tool.completed': 'event',
  'tool.failed': 'error',
  'output.delta': 'message',
  'output.image': 'image',
  'question.asked': 'message',
  'question.answered': 'check',
  'question.auto_resolved': 'check',
  'question.cancelled': 'stop',
};

function eventTitle(type) {
  return t(`event.${type}`);
}

// Keep the transcript chronological, with a single block for adjacent streaming fragments.
// Only provider summaries are displayed. Unknown event payloads never enter the DOM.
export function timeline(run, lane) {
  const items = [];
  const laneId = lane.id ?? lane.modelId;
  const matchesLane = event => event.laneId === laneId || event.laneId === lane.modelId;
  const pending = new Map((isActive(run) ? run.pendingQuestions ?? [] : [])
    .filter(matchesLane).map(question => [question.id, question]));
  const events = (run.events ?? []).filter(matchesLane)
    .sort((a, b) => a.sequence - b.sequence);
  const latestAgent = events.findLast(event => event.type === 'agent.completed');
  const finalAgent = lane.status === 'completed' && latestAgent?.output === lane.output ? latestAgent : null;
  const snapshots = new Set();
  let stepHasOutput = lane.status === 'completed' && Boolean(lane.output);
  for (const event of [...events].reverse()) {
    if (event.type === 'agent.completed') stepHasOutput = Boolean(event.output);
    if (event.type === 'output.delta' && stepHasOutput) snapshots.add(event);
    if (event.type === 'agent.started' || event.type === 'lane.retried') stepHasOutput = false;
  }
  for (const event of events) {
    if (!Object.hasOwn(eventIcons, event.type)) continue;
    const { type, sequence, occurredAt } = event;
    if (type === 'lane.queued' && lane.status !== 'queued') continue;
    if (event === finalAgent || snapshots.has(event)) continue;
    const icon = eventIcons[type];
    const name = eventTitle(type);
    const questionId = event.questionId ?? event.question?.id;
    if (type === 'question.asked') {
      const question = pending.get(questionId);
      pending.delete(questionId);
      items.push({ sequence, occurredAt, icon, title: name, type, question, modelId: event.modelId,
        scope: question?.scope ?? event.scope ?? event.question?.scope,
        step: question?.step ?? event.step ?? event.question?.step,
        blocking: question?.blocking ?? event.blocking ?? event.question?.blocking,
        runBlocked: event.runBlocked, reused: event.reused,
        text: question?.text ?? event.text ?? event.question?.text ?? '' });
      continue;
    }
    if (type === 'question.answered') {
      const automatic = event.source === 'auto' || event.mode === 'auto' || event.automatic === true;
      const answer = event.answer ?? event.text ?? '';
      const title = event.reused ? t('event.answer.reused') : automatic ? t('event.answer.auto') : t('event.answer.user');
      items.push({ sequence, occurredAt, icon, title,
        type, modelId: event.modelId, text: answer });
      continue;
    }
    const label = type.startsWith('agent.') ? event.label ?? event.modelId
      : type.startsWith('tool.') ? event.tool : '';
    const title = label ? `${name} · ${label}` : name;
    const text = event.text ?? event.output ?? event.toolCallId ?? '';
    const previous = items.at(-1);
    if (['output.delta', 'reasoning.summary'].includes(type) && previous?.type === type
      && previous.modelId === event.modelId) {
      previous.text += text;
      if (occurredAt) previous.endedAt = occurredAt;
      continue;
    }
    items.push({ sequence, occurredAt, endedAt: occurredAt, icon, title, text, type, modelId: event.modelId,
      image: type === 'output.image' ? safeImage(event.url) : null });
  }
  for (const question of pending.values()) {
    items.push({ occurredAt: question.askedAt, icon: 'message', title: t('event.question.asked'), type: 'question.asked',
      text: question.text, scope: question.scope, step: question.step, blocking: question.blocking,
      modelId: question.modelId, question });
  }
  if (lane.error && !items.some(item => item.type === 'lane.failed')) {
    items.push({ type: 'lane.failed', icon: 'error', title: t('event.lane.failed'), text: lane.error });
  }
  return items;
}

const connectedEventTypes = new Set([
  'usage.recorded', 'message_start', 'response.created', 'response.in_progress',
  'tool.called', 'thinking.active', 'reasoning.summary', 'output.delta',
]);
const activityEventTypes = new Set([
  'thinking.active', 'reasoning.summary', 'output.delta', 'tool.called',
  'usage.recorded', 'agent.started', 'lane.started',
]);

export function laneLiveProgress(run, lane) {
  const laneId = lane?.id ?? lane?.modelId;
  const events = (run?.events ?? [])
    .filter(event => event.laneId === laneId || event.laneId === lane?.modelId)
    .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));

  let connected = Boolean(lane?.metrics?.responseModel);
  let hasThinkingHeartbeat = false;
  let hasReasoningText = false;
  let reasoningChars = 0;
  let streamedOutput = '';
  let lastActivityAt = null;
  let heartbeatCount = 0;

  for (const event of events) {
    if (connectedEventTypes.has(event.type)) connected = true;
    if (activityEventTypes.has(event.type) && event.occurredAt) lastActivityAt = event.occurredAt;
    if (event.type === 'agent.started') {
      reasoningChars = 0;
      streamedOutput = '';
      hasReasoningText = false;
    } else if (event.type === 'thinking.active') {
      hasThinkingHeartbeat = true;
      heartbeatCount += 1;
    } else if (event.type === 'reasoning.summary' && typeof event.text === 'string' && event.text.trim()) {
      hasReasoningText = true;
      reasoningChars += event.text.length;
    } else if (event.type === 'output.delta' && typeof event.text === 'string') {
      streamedOutput += event.text;
    }
  }

  const outputText = streamedOutput || (typeof lane?.output === 'string' ? lane.output : '');
  const outputChars = outputText.length;
  const outputLines = outputText ? outputText.replace(/\r?\n$/, '').split(/\r\n?|\n/).length : 0;
  const outputTokens = Number.isFinite(lane?.metrics?.outputTokens) && lane.metrics.outputTokens > 0
    ? lane.metrics.outputTokens : null;
  const reasoningTokens = Number.isFinite(lane?.metrics?.reasoningTokens) && lane.metrics.reasoningTokens > 0
    ? lane.metrics.reasoningTokens : null;

  let phase = 'connecting';
  if (outputChars > 0) phase = 'streaming';
  else if (hasThinkingHeartbeat || hasReasoningText) phase = 'thinking';
  else if (connected) phase = 'connected';

  return {
    phase,
    connected,
    hasThinkingHeartbeat,
    hasReasoningText,
    heartbeatCount,
    lastActivityAt,
    reasoningChars,
    outputChars,
    outputLines,
    outputTokens,
    reasoningTokens,
  };
}

// Never load a model-generated URL. Only accept an inline raster or a stored run attachment.
export function safeImage(value) {
  if (typeof value !== 'string') return null;
  if (/^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/]+={0,2}$/i.test(value)) return value;
  return /^\/api\/runs\/[\w-]+\/attachments\/[\w-]+(?:\.(?:png|jpg|webp))?$/.test(value) ? value : null;
}

function byteSize(bytes) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  const index = bytes > 0 ? Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024))) : 0;
  return `${formatNumber(bytes / 1024 ** index)} ${units[index]}`;
}

const counterKeys = [
  'cpuTime', 'ioRead', 'ioWrite',
  'networkRx', 'networkTx',
  'pressureCpuSome', 'pressureMemorySome', 'pressureIoSome',
];

export function resourceRows(resources) {
  const samples = resources.samples ?? [];
  const start = samples[0];
  const finish = samples.at(-1);
  const rows = [];
  for (const key of counterKeys) {
    const label = t(`resources.${key}`);
    const before = start?.[key];
    const after = finish?.[key];
    const valid = samples.length > 1 && Number.isFinite(before?.value) && Number.isFinite(after?.value)
      && before.unit === after.unit && before.provenance === after.provenance && after.value >= before.value;
    const value = valid ? after.value - before.value : null;
    rows.push([label, value === null ? '—' : after.unit === 'bytes' ? byteSize(value)
      : after.unit === 'µs' ? duration(value / 1000) : `${formatNumber(value)} ${after.unit}`, after?.provenance]);
  }
  for (const [key, labelKey] of [['memory', 'resources.finalMemory'], ['peakMemory', 'resources.peakMemory']]) {
    const counter = finish?.[key];
    rows.push([t(labelKey), Number.isFinite(counter?.value) ? byteSize(counter.value) : '—', counter?.provenance]);
  }
  rows.push([t('resources.storedData'), Number.isFinite(resources.storageBytes) ? byteSize(resources.storageBytes) : '—']);
  rows.push([t('resources.storageCost'), money(resources.storageCostUsd?.value), resources.storageCostUsd?.provenance]);
  return rows;
}

export function apiClient(fetchRequest = fetch) {
  async function request(path, body) {
    const options = { cache: 'no-store', mode: 'same-origin', redirect: 'error' };
    if (body !== undefined) {
      options.method = 'POST';
      options.headers = { 'Content-Type': 'application/json' };
      options.body = JSON.stringify(body);
    }
    const response = await fetchRequest(`./api/${path}`, options);
    const data = await response.json().catch(() => null);
    if (!response.ok || data === null) {
      const details = typeof data?.error === 'string' ? data.error : `Server returned ${response.status}.`;
      throw new Error(details);
    }
    return data;
  }
  const path = id => `runs/${encodeURIComponent(id)}`;
  return {
    session: () => request('auth/session'),
    tailscaleSignIn: () => request('auth/tailscale', {}),
    logout: () => request('auth/logout', {}),
    config: () => request('config'),
    refreshModels: () => request('models/refresh', {}),
    history: ({ limit, cursor } = {}) => {
      const params = new URLSearchParams();
      if (limit !== undefined && limit !== null) params.set('limit', String(limit));
      if (cursor !== undefined && cursor !== null && cursor !== '') params.set('cursor', String(cursor));
      const query = params.toString();
      return request(query ? `runs?${query}` : 'runs');
    },
    run: id => request(path(id)),
    create: input => request('runs', input),
    cancel: id => request(`${path(id)}/cancel`, {}),
    retryRun: (id, input = {}) => request(`${path(id)}/retry`, input),
    retryLane: (id, modelId) => request(`${path(id)}/lanes/${encodeURIComponent(modelId)}/retry`, {}),
    answer: (id, questionId, answer) => request(`${path(id)}/answers`, { questionId, answer }),
    review: (id, input) => request(`${path(id)}/reviews`, input),
  };
}
