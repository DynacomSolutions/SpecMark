import { isTruncationStopReason } from './providers/shared.js';
import { DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT } from './storage/schema.js';
import { redact, redactText } from './storage/redact.js';

export const terminalRunEvent = type => /^run\.(?:completed|partial|failed|cancelled)$/.test(type);
export { DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT };

export function encodeListCursor({ createdAt, id }) {
  return Buffer.from(JSON.stringify({ createdAt, id }), 'utf8').toString('base64url');
}

export function decodeListCursor(cursor) {
  if (typeof cursor !== 'string' || !cursor || cursor.length > 512 || !/^[A-Za-z0-9_-]+$/.test(cursor)) {
    throw new TypeError('Invalid pagination cursor.');
  }
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw new TypeError('Invalid pagination cursor.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new TypeError('Invalid pagination cursor.');
  }
  const keys = Object.keys(parsed);
  if (keys.length !== 2 || typeof parsed.createdAt !== 'string' || !parsed.createdAt.trim()
    || typeof parsed.id !== 'string' || !parsed.id.trim() || parsed.id.includes('\0')
    || parsed.createdAt.includes('\0')) {
    throw new TypeError('Invalid pagination cursor.');
  }
  if (encodeListCursor(parsed) !== cursor) {
    throw new TypeError('Invalid pagination cursor.');
  }
  return { createdAt: parsed.createdAt, id: parsed.id };
}

function normalizeListLimit(limit) {
  if (limit === undefined) return DEFAULT_LIST_LIMIT;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIST_LIMIT) {
    throw new TypeError(`Limit must be an integer between 1 and ${MAX_LIST_LIMIT}.`);
  }
  return limit;
}

function readSummaryRow(row) {
  if (row.initial_snapshot !== undefined && row.snapshot !== undefined) {
    const { id, createdAt, status, scenario, modelIds, lanes } = readRun(row);
    const hasTruncated = Array.isArray(lanes) && lanes.some(lane =>
      lane?.truncated === true
      || lane?.metrics?.truncated === true
      || isTruncationStopReason(lane?.stopReason ?? lane?.metrics?.stopReason ?? lane?.metrics?.models?.at(-1)?.stopReason));
    return {
      id, createdAt, status,
      scenario: { id: scenario?.id, title: scenario?.title, version: scenario?.version },
      modelIds,
      ...(hasTruncated && { hasTruncated: true }),
    };
  }
  const modelIds = typeof row.model_ids === 'string'
    ? JSON.parse(row.model_ids)
    : Array.isArray(row.model_ids) ? row.model_ids : [];
  const hasTruncated = row.has_truncated === true || row.has_truncated === 1 || row.has_truncated === '1';
  return {
    id: row.id,
    createdAt: row.created_at,
    status: row.status,
    scenario: {
      id: row.scenario_id ?? undefined,
      title: row.scenario_title ?? undefined,
      version: row.scenario_version ?? undefined,
    },
    modelIds,
    ...(hasTruncated && { hasTruncated: true }),
  };
}

function assertObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object`);
  }
}

function assertRunId(id) {
  if (typeof id !== 'string' || !id.trim() || id.includes('\0') || redactText(id) !== id) {
    throw new TypeError('Run ID must be a non-empty string without credentials');
  }
}

function runSnapshots(run) {
  assertObject(run, 'Run');
  assertRunId(run.id);
  const { id, scenario, modelIds, prompt, settings, createdAt, events, ...state } = run;
  return {
    configuration: { id, scenario, modelIds, prompt, settings },
    state,
  };
}

function readRun(row) {
  const { configuration } = runSnapshots(JSON.parse(row.initial_snapshot));
  return { ...configuration, ...JSON.parse(row.snapshot), createdAt: row.created_at };
}

function readEvent(runId, row) {
  return {
    ...JSON.parse(row.payload),
    runId,
    sequence: Number(row.sequence),
    occurredAt: row.occurred_at,
  };
}

function eventPayload(event) {
  assertObject(event, 'Event');
  if (typeof event.type !== 'string' || !event.type.trim()) {
    throw new TypeError('Event type must be a non-empty string');
  }
  const { sequence, occurredAt, runId, ...payload } = event;
  return JSON.stringify(redact(payload));
}

export async function createStore(env = process.env) {
  let backend;
  if (env.SPECMARK_DATABASE_URL !== undefined) {
    const { openPostgres } = await import('./storage/postgres.js');
    backend = await openPostgres(env.SPECMARK_DATABASE_URL, {
      production: env.NODE_ENV === 'production',
    });
  } else {
    if (env.NODE_ENV === 'production') {
      throw new Error('SPECMARK_DATABASE_URL is required in production');
    }
    const { openSQLite } = await import('./storage/sqlite.js');
    backend = openSQLite(env);
  }

  let closing;
  const pending = new Set();

  async function track(result) {
    const operation = Promise.resolve(result);
    pending.add(operation);
    try {
      return await operation;
    } finally {
      pending.delete(operation);
    }
  }

  function assertOpen() {
    if (closing) throw new Error('Store is closed');
  }

  async function createRun(run, events) {
    assertOpen();
    const { configuration, state } = runSnapshots(run);
    const { id } = configuration;
    const createdAt = new Date(run.createdAt ?? Date.now()).toISOString();
    const safeState = redact(state);
    const stored = JSON.stringify({ ...redact(configuration), ...safeState, createdAt });
    const rows = await track(backend.create(id, createdAt, stored, JSON.stringify(safeState),
      events.map(eventPayload)));
    return { run: JSON.parse(stored), events: rows.map(row => readEvent(id, row)) };
  }

  return {
    async create(run) {
      return (await createRun(run, [])).run;
    },
    async createWithEvents(run, events) {
      return (await createRun(run, events)).events;
    },
    async append(runId, event) {
      assertOpen();
      assertRunId(runId);
      const row = await track(backend.append(runId, eventPayload(event)));
      return readEvent(runId, row);
    },
    async save(run) {
      assertOpen();
      const { state } = runSnapshots(run);
      if (!(await track(backend.save(run.id, JSON.stringify(redact(state)))))) {
        throw new Error('Run does not exist');
      }
    },
    async transition(runId, event, deriveSnapshot) {
      assertOpen();
      assertRunId(runId);
      // SQLite calls this inside a synchronous transaction. Only the serialized
      // snapshot crosses into the database driver.
      const row = await track(backend.append(runId, eventPayload(event), reserved => {
        const run = deriveSnapshot(readEvent(runId, reserved));
        if (typeof run?.then === 'function') {
          Promise.resolve(run).catch(() => {});
          throw new TypeError('Snapshot derivation must be synchronous');
        }
        const { configuration, state } = runSnapshots(run);
        if (configuration.id !== runId) throw new Error('Run IDs must match');
        return JSON.stringify(redact(state));
      }, terminalRunEvent(event.type)));
      return readEvent(runId, row);
    },
    async get(runId) {
      assertOpen();
      assertRunId(runId);
      const record = await track(backend.get(runId));
      if (!record) return null;
      return { ...readRun(record.run), events: record.events.map((row) => readEvent(runId, row)) };
    },
    async list(options = {}) {
      assertOpen();
      const limit = normalizeListLimit(options?.limit);
      const cursor = options?.cursor !== undefined && options?.cursor !== null
        ? decodeListCursor(options.cursor)
        : null;
      const rows = await track(backend.list({ limit, cursor }));
      const hasMore = rows.length > limit;
      const slice = hasMore ? rows.slice(0, limit) : rows;
      const runs = slice.map(readSummaryRow);
      const last = runs.at(-1);
      const nextCursor = hasMore && last
        ? encodeListCursor({ createdAt: last.createdAt, id: last.id })
        : null;
      return { runs, nextCursor };
    },
    async close() {
      closing ??= Promise.allSettled(pending).then(() => backend.close());
      await closing;
    },
  };
}
