import { isTruncationStopReason } from '../providers/shared.js';

export const schema = `
  CREATE TABLE IF NOT EXISTS specmark_runs (
    id TEXT PRIMARY KEY NOT NULL,
    created_at TEXT NOT NULL,
    initial_snapshot TEXT NOT NULL,
    snapshot TEXT NOT NULL,
    summary TEXT,
    summary_sequence BIGINT,
    last_sequence BIGINT NOT NULL DEFAULT 0
  );

  CREATE INDEX IF NOT EXISTS specmark_runs_created_at_id_idx
    ON specmark_runs (created_at DESC, id DESC);

  CREATE TABLE IF NOT EXISTS specmark_events (
    run_id TEXT NOT NULL REFERENCES specmark_runs(id),
    sequence BIGINT NOT NULL,
    occurred_at TEXT NOT NULL,
    payload TEXT NOT NULL,
    PRIMARY KEY (run_id, sequence)
  );
`;

export const DEFAULT_LIST_LIMIT = 50;
export const MAX_LIST_LIMIT = 50;
export const BACKFILL_BATCH_SIZE = 50;

export function hasTruncatedLane(lanes) {
  return Array.isArray(lanes) && lanes.some(lane =>
    lane?.truncated === true
    || lane?.metrics?.truncated === true
    || isTruncationStopReason(lane?.stopReason ?? lane?.metrics?.stopReason ?? lane?.metrics?.models?.at(-1)?.stopReason));
}

export function buildRunSummary(initial, state, createdAt) {
  const scenario = initial?.scenario;
  const summary = {
    id: initial?.id,
    createdAt: createdAt ?? initial?.createdAt,
    status: state?.status,
    scenario: {
      id: scenario?.id,
      title: scenario?.title,
      version: scenario?.version,
    },
    modelIds: Array.isArray(initial?.modelIds) ? initial.modelIds : [],
    ...(hasTruncatedLane(state?.lanes) && { hasTruncated: true }),
  };
  return JSON.stringify(summary);
}

export function mergeRunSummary(existingSummary, initialSnapshot, createdAt, nextState) {
  if (typeof existingSummary === 'string' && existingSummary) {
    const parsed = JSON.parse(existingSummary);
    return buildRunSummary(parsed, nextState, createdAt ?? parsed.createdAt);
  }
  if (typeof initialSnapshot === 'string' && initialSnapshot) {
    return buildRunSummary(JSON.parse(initialSnapshot), nextState, createdAt);
  }
  return null;
}

export const queries = {
  create: `
    INSERT INTO specmark_runs (id, created_at, initial_snapshot, snapshot, summary, summary_sequence)
    VALUES ($1, $2, $3, $4, $5, 0)
  `,
  save: `
    UPDATE specmark_runs
    SET
      snapshot = $2,
      summary = COALESCE($3, summary),
      summary_sequence = CASE WHEN $3 IS NOT NULL THEN last_sequence ELSE summary_sequence END
    WHERE id = $1
  `,
  summaryForUpdate: `
    SELECT
      created_at,
      summary,
      CASE WHEN summary IS NULL THEN initial_snapshot ELSE NULL END AS initial_snapshot
    FROM specmark_runs
    WHERE id = $1
  `,
  summaryForUpdatePostgres: `
    SELECT
      created_at,
      summary,
      CASE WHEN summary IS NULL THEN initial_snapshot ELSE NULL END AS initial_snapshot
    FROM specmark_runs
    WHERE id = $1
    FOR UPDATE
  `,
  reserveSequence: `
    UPDATE specmark_runs
    SET
      summary_sequence = CASE
        WHEN summary IS NOT NULL AND summary_sequence = last_sequence THEN last_sequence + 1
        ELSE summary_sequence
      END,
      last_sequence = last_sequence + 1
    WHERE id = $1 RETURNING last_sequence, created_at, summary
  `,
  reserveTerminal: `
    UPDATE specmark_runs
    SET
      summary_sequence = CASE
        WHEN summary IS NOT NULL AND summary_sequence = last_sequence THEN last_sequence + 1
        ELSE summary_sequence
      END,
      last_sequence = last_sequence + 1
    WHERE id = $1 RETURNING last_sequence, created_at, snapshot, summary
  `,
  insertEvent: `
    INSERT INTO specmark_events (run_id, sequence, occurred_at, payload)
    VALUES ($1, $2, $3, $4)
  `,
  run: 'SELECT created_at, initial_snapshot, snapshot FROM specmark_runs WHERE id = $1',
  events: `
    SELECT sequence, occurred_at, payload FROM specmark_events
    WHERE run_id = $1 ORDER BY sequence
  `,
  list: `
    SELECT
      id,
      created_at,
      summary,
      CASE
        WHEN summary IS NULL OR summary_sequence IS NULL OR summary_sequence != last_sequence OR (
          summary NOT LIKE '%"status":"completed"%'
          AND summary NOT LIKE '%"status":"partial"%'
          AND summary NOT LIKE '%"status":"failed"%'
          AND summary NOT LIKE '%"status":"cancelled"%'
        ) THEN initial_snapshot
        ELSE NULL
      END AS initial_snapshot,
      CASE
        WHEN summary IS NULL OR summary_sequence IS NULL OR summary_sequence != last_sequence OR (
          summary NOT LIKE '%"status":"completed"%'
          AND summary NOT LIKE '%"status":"partial"%'
          AND summary NOT LIKE '%"status":"failed"%'
          AND summary NOT LIKE '%"status":"cancelled"%'
        ) THEN snapshot
        ELSE NULL
      END AS snapshot
    FROM specmark_runs
    ORDER BY created_at DESC, id DESC
    LIMIT $1
  `,
  listAfter: `
    SELECT
      id,
      created_at,
      summary,
      CASE
        WHEN summary IS NULL OR summary_sequence IS NULL OR summary_sequence != last_sequence OR (
          summary NOT LIKE '%"status":"completed"%'
          AND summary NOT LIKE '%"status":"partial"%'
          AND summary NOT LIKE '%"status":"failed"%'
          AND summary NOT LIKE '%"status":"cancelled"%'
        ) THEN initial_snapshot
        ELSE NULL
      END AS initial_snapshot,
      CASE
        WHEN summary IS NULL OR summary_sequence IS NULL OR summary_sequence != last_sequence OR (
          summary NOT LIKE '%"status":"completed"%'
          AND summary NOT LIKE '%"status":"partial"%'
          AND summary NOT LIKE '%"status":"failed"%'
          AND summary NOT LIKE '%"status":"cancelled"%'
        ) THEN snapshot
        ELSE NULL
      END AS snapshot
    FROM specmark_runs
    WHERE (created_at, id) < ($1, $2)
    ORDER BY created_at DESC, id DESC
    LIMIT $3
  `,
  listMissingSummary: `
    SELECT id, created_at, initial_snapshot, snapshot
    FROM specmark_runs
    WHERE summary IS NULL OR summary_sequence IS NULL OR summary_sequence != last_sequence
    ORDER BY created_at DESC, id DESC
    LIMIT $1
  `,
  listMissingSummaryPostgres: `
    SELECT id, created_at, initial_snapshot, snapshot
    FROM specmark_runs
    WHERE summary IS NULL OR summary_sequence IS NULL OR summary_sequence != last_sequence
    ORDER BY created_at DESC, id DESC
    LIMIT $1
    FOR UPDATE
  `,
  updateSummary: `
    UPDATE specmark_runs
    SET summary = $2, summary_sequence = last_sequence
    WHERE id = $1
      AND (summary IS NULL OR summary_sequence IS NULL OR summary_sequence != last_sequence)
  `,
};

export function prepareEvent(sequence, payload) {
  if (!sequence) throw new Error('Run does not exist');
  // The reservation holds the row lock. A late commit after a lost reply
  // cannot slip between this check and a competing terminal transition.
  if (sequence.snapshot !== undefined && !['queued', 'running'].includes(JSON.parse(sequence.snapshot).status)) {
    throw new Error('Run already settled');
  }
  const value = Number(sequence.last_sequence);
  if (!Number.isSafeInteger(value)) throw new Error('Run event sequence exceeds the safe integer range');
  return { sequence: value, occurred_at: new Date().toISOString(), payload };
}
