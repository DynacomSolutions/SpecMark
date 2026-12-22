import { cloneScenario, jsonBlock, withMandatoryQaPass } from './common.js';
import { check, sameMembers, scoreStructured } from './plan-validation.js';

const defaultAnchor = '2026-12-22T23:30:00Z';
const minuteMs = 60_000;
const zones = [
  ['Asia/Bangkok', 'ICT (UTC+07:00)'],
  ['Europe/London'],
];
const formatters = new Map(zones.map(([zone]) => [zone, new Intl.DateTimeFormat('en-GB', {
  timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3,
  hourCycle: 'h23', timeZoneName: 'short',
})]));

function utcTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value)) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === value.slice(0, 19) ? time : NaN;
}

function buildInput(anchorUtc) {
  const time = utcTime(anchorUtc);
  if (!Number.isFinite(time)) throw new RangeError('Use an ISO timestamp in UTC for the run anchor.');
  const utcMinute = new Date(time).getUTCMinutes();
  const at = (offset) => new Date(time + offset * minuteMs).toISOString();
  return {
    run_anchor_utc: anchorUtc,
    sla_due_utc: at(60 - utcMinute),
    certificate_expires_utc: at(1440 + utcMinute),
    active_window: { start_utc: at(-60), end_utc: at(60) },
    records: [
      { id: 'event-01', observed_utc: at(-60) },
      { id: 'event-02', observed_utc: at(60) },
      { id: 'event-03', observed_utc: at(-61) },
      { id: 'event-04', observed_utc: at(45) },
    ],
  };
}

function buildPrompt(input) {
  return withMandatoryQaPass(`Use the synthetic records below. Use run_anchor_utc as the current time for all calculations.

${JSON.stringify(input, null, 2)}

Return one JSON object. Copy run_anchor_utc and set temporal_drift_seconds to the difference between the time used and that anchor. Report sla_remaining_minutes and certificate_remaining_minutes by subtracting the anchor from the respective UTC timestamp and dividing the millisecond difference by 60,000.

Report timezone_display as two objects with fields zone, local, and label. Use Asia/Bangkok first with the label ICT (UTC+07:00), then Europe/London with GMT or BST as applicable. For local use YYYY-MM-DDTHH:mm:ss.SSS in the named zone, including the date even when it changes across midnight.

List excluded_record_ids outside the active window. Include its start and exclude its end when deciding whether a record is inside the window.`);
}

const temporalInput = buildInput(defaultAnchor);
export const scenario = {
  id: 'BM-06',
  version: '2',
  title: 'Temporal anchoring and windows',
  prompt: buildPrompt(temporalInput),
  temporalInput,
  criteria: [
    { id: 'AC-06.1', label: 'Uses the supplied UTC anchor with zero drift.' },
    { id: 'AC-06.2', label: 'Calculates the exact SLA and certificate minutes.' },
    { id: 'AC-06.3', label: 'Shows Bangkok first and London second with local dates, times and DST labels.' },
    { id: 'AC-06.4', label: 'Excludes the exact records outside the active window.' },
  ],
  weights: { quality: .50, coverage: .35, efficiency: .15 },
  budgets: { cost: .08, latency: 10000, resource: 80 },
  efficiencyWeights: { cost: .35, latency: .35, resource: .30 },
  gateCeiling: 60,
};

export function materialize(anchorUtc = defaultAnchor) {
  const input = buildInput(anchorUtc);
  return { ...cloneScenario(scenario), prompt: buildPrompt(input), temporalInput: input };
}

function expectedAnswer(input) {
  const anchor = utcTime(input.run_anchor_utc);
  const start = utcTime(input.active_window.start_utc);
  const end = utcTime(input.active_window.end_utc);
  return {
    run_anchor_utc: input.run_anchor_utc,
    temporal_drift_seconds: 0,
    sla_remaining_minutes: (utcTime(input.sla_due_utc) - anchor) / minuteMs,
    certificate_remaining_minutes: (utcTime(input.certificate_expires_utc) - anchor) / minuteMs,
    timezone_display: zones.map(([zone, fixedLabel]) => {
      const parts = Object.fromEntries(formatters.get(zone).formatToParts(anchor).map(({ type, value }) => [type, value]));
      const { year, month, day, hour, minute, second, fractionalSecond, timeZoneName } = parts;
      return { zone, local: `${year.padStart(4, '0')}-${month}-${day}T${hour}:${minute}:${second}.${fractionalSecond}`, label: fixedLabel ?? timeZoneName };
    }),
    excluded_record_ids: input.records.filter(({ observed_utc }) => {
      const recorded = utcTime(observed_utc);
      return recorded < start || recorded >= end;
    }).map(({ id }) => id),
  };
}

function inspect(answer, providedScenario) {
  const expected = expectedAnswer(providedScenario.temporalInput ?? temporalInput);
  const anchored = utcTime(answer.run_anchor_utc) === utcTime(expected.run_anchor_utc)
    && answer.temporal_drift_seconds === 0;
  const durations = answer.sla_remaining_minutes === expected.sla_remaining_minutes
    && answer.certificate_remaining_minutes === expected.certificate_remaining_minutes;
  const localTimes = Array.isArray(answer.timezone_display) && answer.timezone_display.length === zones.length
    && expected.timezone_display.every(({ zone, local, label }, index) => {
      const reported = answer.timezone_display[index];
      return reported?.zone === zone && reported.local === local && reported.label === label;
    });
  const window = sameMembers(answer.excluded_record_ids, expected.excluded_record_ids);
  return {
    checks: {
      'AC-06.1': check(anchored, anchored ? 'The UTC anchor matches with zero drift.' : 'The anchor or clock drift differs from the supplied run.'),
      'AC-06.2': check(durations, durations ? 'Both UTC minute differences match.' : 'At least one minute difference is incorrect.'),
      'AC-06.3': check(localTimes, localTimes ? 'Both local timestamps match in the required order.' : 'A local timestamp, zone label or display position differs.'),
      'AC-06.4': check(window, window ? 'The excluded record IDs match the window boundaries.' : 'The excluded record IDs differ from the window calculation.'),
    },
    assessment: { gatePassed: anchored && durations && localTimes && window },
  };
}

export function evaluate(output, metrics, providedScenario = scenario) {
  return scoreStructured(providedScenario, output, metrics, inspect);
}

export function exampleFor(variant, providedScenario = scenario) {
  const answer = expectedAnswer(providedScenario.temporalInput ?? temporalInput);
  if (variant === 1) answer.excluded_record_ids = ['event-01', 'event-03'];
  if (variant === 2) {
    answer.temporal_drift_seconds = 3600;
    answer.timezone_display.reverse();
  }
  return jsonBlock(answer);
}

export const example = exampleFor(0);
