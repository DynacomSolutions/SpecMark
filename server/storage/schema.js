export const schema = `
  CREATE TABLE IF NOT EXISTS specmark_runs (
    id TEXT PRIMARY KEY NOT NULL,
    created_at TEXT NOT NULL,
    initial_snapshot TEXT NOT NULL,
    snapshot TEXT NOT NULL,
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

export const queries = {
  create: `
    INSERT INTO specmark_runs (id, created_at, initial_snapshot, snapshot)
    VALUES ($1, $2, $3, $4)
  `,
  save: 'UPDATE specmark_runs SET snapshot = $2 WHERE id = $1',
  reserveSequence: `
    UPDATE specmark_runs SET last_sequence = last_sequence + 1
    WHERE id = $1 RETURNING last_sequence
  `,
  reserveTerminal: `
    UPDATE specmark_runs SET last_sequence = last_sequence + 1
    WHERE id = $1 RETURNING last_sequence, snapshot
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
  listSqlite: `
    SELECT
      id,
      created_at,
      json_extract(snapshot, '$.status') AS status,
      json_extract(initial_snapshot, '$.scenario.id') AS scenario_id,
      json_extract(initial_snapshot, '$.scenario.title') AS scenario_title,
      json_extract(initial_snapshot, '$.scenario.version') AS scenario_version,
      json_extract(initial_snapshot, '$.modelIds') AS model_ids,
      EXISTS (
        SELECT 1
        FROM json_each(
          CASE
            WHEN json_type(snapshot, '$.lanes') = 'array' THEN json_extract(snapshot, '$.lanes')
            ELSE '[]'
          END
        ) AS lane
        WHERE json_type(lane.value, '$.truncated') = 'true'
          OR json_type(lane.value, '$.metrics.truncated') = 'true'
          OR COALESCE(
            json_extract(lane.value, '$.stopReason'),
            json_extract(lane.value, '$.metrics.stopReason'),
            json_extract(lane.value, '$.metrics.models[#-1].stopReason')
          ) IN ('max_tokens', 'max_output_tokens', 'incomplete', 'length', 'MAX_TOKENS')
      ) AS has_truncated
    FROM specmark_runs
    ORDER BY created_at DESC, id DESC
    LIMIT $1
  `,
  listSqliteAfter: `
    SELECT
      id,
      created_at,
      json_extract(snapshot, '$.status') AS status,
      json_extract(initial_snapshot, '$.scenario.id') AS scenario_id,
      json_extract(initial_snapshot, '$.scenario.title') AS scenario_title,
      json_extract(initial_snapshot, '$.scenario.version') AS scenario_version,
      json_extract(initial_snapshot, '$.modelIds') AS model_ids,
      EXISTS (
        SELECT 1
        FROM json_each(
          CASE
            WHEN json_type(snapshot, '$.lanes') = 'array' THEN json_extract(snapshot, '$.lanes')
            ELSE '[]'
          END
        ) AS lane
        WHERE json_type(lane.value, '$.truncated') = 'true'
          OR json_type(lane.value, '$.metrics.truncated') = 'true'
          OR COALESCE(
            json_extract(lane.value, '$.stopReason'),
            json_extract(lane.value, '$.metrics.stopReason'),
            json_extract(lane.value, '$.metrics.models[#-1].stopReason')
          ) IN ('max_tokens', 'max_output_tokens', 'incomplete', 'length', 'MAX_TOKENS')
      ) AS has_truncated
    FROM specmark_runs
    WHERE (created_at, id) < ($1, $2)
    ORDER BY created_at DESC, id DESC
    LIMIT $3
  `,
  listPostgres: `
    SELECT
      id,
      created_at,
      (snapshot::jsonb)->>'status' AS status,
      (initial_snapshot::jsonb)->'scenario'->>'id' AS scenario_id,
      (initial_snapshot::jsonb)->'scenario'->>'title' AS scenario_title,
      (initial_snapshot::jsonb)->'scenario'->'version' AS scenario_version,
      (initial_snapshot::jsonb)->'modelIds' AS model_ids,
      EXISTS (
        SELECT 1
        FROM jsonb_array_elements(
          CASE
            WHEN jsonb_typeof((snapshot::jsonb)->'lanes') = 'array' THEN (snapshot::jsonb)->'lanes'
            ELSE '[]'::jsonb
          END
        ) AS lane
        WHERE lane->'truncated' = 'true'::jsonb
          OR lane->'metrics'->'truncated' = 'true'::jsonb
          OR COALESCE(
            lane->>'stopReason',
            lane->'metrics'->>'stopReason',
            CASE
              WHEN jsonb_typeof(lane->'metrics'->'models') = 'array'
                AND jsonb_array_length(lane->'metrics'->'models') > 0
              THEN (lane->'metrics'->'models'->(jsonb_array_length(lane->'metrics'->'models') - 1))->>'stopReason'
              ELSE NULL
            END
          ) IN ('max_tokens', 'max_output_tokens', 'incomplete', 'length', 'MAX_TOKENS')
      ) AS has_truncated
    FROM specmark_runs
    ORDER BY created_at DESC, id DESC
    LIMIT $1
  `,
  listPostgresAfter: `
    SELECT
      id,
      created_at,
      (snapshot::jsonb)->>'status' AS status,
      (initial_snapshot::jsonb)->'scenario'->>'id' AS scenario_id,
      (initial_snapshot::jsonb)->'scenario'->>'title' AS scenario_title,
      (initial_snapshot::jsonb)->'scenario'->'version' AS scenario_version,
      (initial_snapshot::jsonb)->'modelIds' AS model_ids,
      EXISTS (
        SELECT 1
        FROM jsonb_array_elements(
          CASE
            WHEN jsonb_typeof((snapshot::jsonb)->'lanes') = 'array' THEN (snapshot::jsonb)->'lanes'
            ELSE '[]'::jsonb
          END
        ) AS lane
        WHERE lane->'truncated' = 'true'::jsonb
          OR lane->'metrics'->'truncated' = 'true'::jsonb
          OR COALESCE(
            lane->>'stopReason',
            lane->'metrics'->>'stopReason',
            CASE
              WHEN jsonb_typeof(lane->'metrics'->'models') = 'array'
                AND jsonb_array_length(lane->'metrics'->'models') > 0
              THEN (lane->'metrics'->'models'->(jsonb_array_length(lane->'metrics'->'models') - 1))->>'stopReason'
              ELSE NULL
            END
          ) IN ('max_tokens', 'max_output_tokens', 'incomplete', 'length', 'MAX_TOKENS')
      ) AS has_truncated
    FROM specmark_runs
    WHERE (created_at, id) < ($1, $2)
    ORDER BY created_at DESC, id DESC
    LIMIT $3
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
