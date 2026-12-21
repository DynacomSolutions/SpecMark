export const schema = `
  CREATE TABLE IF NOT EXISTS specmark_runs (
    id TEXT PRIMARY KEY NOT NULL,
    created_at TEXT NOT NULL,
    initial_snapshot TEXT NOT NULL,
    snapshot TEXT NOT NULL,
    last_sequence BIGINT NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS specmark_events (
    run_id TEXT NOT NULL REFERENCES specmark_runs(id),
    sequence BIGINT NOT NULL,
    occurred_at TEXT NOT NULL,
    payload TEXT NOT NULL,
    PRIMARY KEY (run_id, sequence)
  );
`;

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
  insertEvent: `
    INSERT INTO specmark_events (run_id, sequence, occurred_at, payload)
    VALUES ($1, $2, $3, $4)
  `,
  run: 'SELECT created_at, initial_snapshot, snapshot FROM specmark_runs WHERE id = $1',
  events: `
    SELECT sequence, occurred_at, payload FROM specmark_events
    WHERE run_id = $1 ORDER BY sequence
  `,
  list: 'SELECT created_at, initial_snapshot, snapshot FROM specmark_runs ORDER BY created_at DESC, id',
};

export function prepareEvent(sequence, payload) {
  if (!sequence) throw new Error('Run does not exist');
  const value = Number(sequence.last_sequence);
  if (!Number.isSafeInteger(value)) throw new Error('Run event sequence exceeds the safe integer range');
  return { sequence: value, occurred_at: new Date().toISOString(), payload };
}
