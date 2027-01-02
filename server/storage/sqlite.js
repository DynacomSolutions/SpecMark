import { closeSync, constants, fstatSync, mkdirSync, openSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import {
  BACKFILL_BATCH_SIZE,
  buildRunSummary,
  mergeRunSummary,
  prepareEvent,
  queries,
  schema,
} from './schema.js';

const projectRoot = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));

function assertOutsideProject(path) {
  const fromProject = relative(projectRoot, path);
  if (!isAbsolute(fromProject) && fromProject !== '..' && !fromProject.startsWith(`..${sep}`)) {
    throw new Error('SPECMARK_DB_PATH must be outside the application directory');
  }
}

function storagePath(env) {
  const stateHome = env.XDG_STATE_HOME || join(homedir(), '.local', 'state');
  const path = resolve(env.SPECMARK_DB_PATH || join(stateHome, 'specmark', 'runs.sqlite'));
  assertOutsideProject(path);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const directory = realpathSync(dirname(path));
  const file = join(directory, basename(path));
  assertOutsideProject(file);

  // Pre-create the file privately so SQLite WAL files inherit its permissions.
  const fd = openSync(file, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || (process.platform !== 'win32' && (info.mode & 0o077))) {
      throw new Error('SPECMARK_DB_PATH must be a private regular file');
    }
  } finally {
    closeSync(fd);
  }
  return file;
}

export function openSQLite(env) {
  const db = new DatabaseSync(storagePath(env));

  function transaction(begin, work) {
    db.exec(begin);
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }

  try {
    db.exec('PRAGMA busy_timeout = 15000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON');
    transaction('BEGIN IMMEDIATE', () => {
      db.exec(schema);
      const columns = db.prepare('PRAGMA table_info(specmark_runs)').all();
      if (!columns.some(col => col.name === 'summary')) {
        db.exec('ALTER TABLE specmark_runs ADD COLUMN summary TEXT');
      }
      if (!columns.some(col => col.name === 'summary_sequence')) {
        db.exec('ALTER TABLE specmark_runs ADD COLUMN summary_sequence BIGINT');
      }
    });
    const sqliteQueries = {
      create: queries.create,
      save: queries.save,
      summaryForUpdate: queries.summaryForUpdate,
      reserveSequence: queries.reserveSequence,
      reserveTerminal: queries.reserveTerminal,
      insertEvent: queries.insertEvent,
      run: queries.run,
      events: queries.events,
      list: queries.list,
      listAfter: queries.listAfter,
      listMissingSummary: queries.listMissingSummary,
      updateSummary: queries.updateSummary,
    };
    const sql = Object.fromEntries(Object.entries(sqliteQueries).map(([name, query]) => [name, db.prepare(query)]));
    const bind = (...values) => Object.fromEntries(values.map((value, i) => [`$${i + 1}`, value]));

    for (;;) {
      const updated = transaction('BEGIN IMMEDIATE', () => {
        const batch = sql.listMissingSummary.all(bind(BACKFILL_BATCH_SIZE));
        for (const row of batch) {
          const summary = buildRunSummary(JSON.parse(row.initial_snapshot), JSON.parse(row.snapshot), row.created_at);
          sql.updateSummary.run(bind(row.id, summary));
        }
        return batch.length;
      });
      if (updated < BACKFILL_BATCH_SIZE) break;
    }

    function insertEvent(id, payload, terminal) {
      const reservation = terminal ? sql.reserveTerminal : sql.reserveSequence;
      const reserved = reservation.get(bind(id));
      const event = prepareEvent(reserved, payload);
      sql.insertEvent.run(bind(id, event.sequence, event.occurred_at, event.payload));
      return { event, reserved };
    }

    return {
      create(id, createdAt, initialSnapshot, snapshot, payloads, summary) {
        const computedSummary = summary ?? buildRunSummary(JSON.parse(initialSnapshot), JSON.parse(snapshot), createdAt);
        return transaction('BEGIN IMMEDIATE', () => {
          sql.create.run(bind(id, createdAt, initialSnapshot, snapshot, computedSummary));
          return payloads.map(payload => insertEvent(id, payload).event);
        });
      },
      save(id, snapshot, summary) {
        if (summary !== undefined) {
          return sql.save.run(bind(id, snapshot, summary)).changes;
        }
        return transaction('BEGIN IMMEDIATE', () => {
          const existing = sql.summaryForUpdate.get(bind(id));
          if (!existing) return 0;
          const nextSummary = mergeRunSummary(existing.summary, existing.initial_snapshot, existing.created_at, JSON.parse(snapshot));
          return sql.save.run(bind(id, snapshot, nextSummary)).changes;
        });
      },
      append(id, payload, snapshotForEvent, terminal) {
        return transaction('BEGIN IMMEDIATE', () => {
          const { event, reserved } = insertEvent(id, payload, terminal);
          if (snapshotForEvent) {
            const derived = snapshotForEvent(event);
            const nextSnapshot = typeof derived === 'string' ? derived : derived.snapshot;
            const nextSummary = typeof derived === 'string'
              ? mergeRunSummary(reserved.summary, null, reserved.created_at, JSON.parse(nextSnapshot))
              : derived.summary ?? mergeRunSummary(reserved.summary, null, reserved.created_at, JSON.parse(nextSnapshot));
            if (sql.save.run(bind(id, nextSnapshot, nextSummary)).changes !== 1) {
              throw new Error('Run does not exist');
            }
          }
          return event;
        });
      },
      get(id) {
        return transaction('BEGIN', () => {
          const run = sql.run.get(bind(id));
          return run && { run, events: sql.events.all(bind(id)) };
        });
      },
      list({ limit, cursor } = {}) {
        const fetchLimit = limit + 1;
        return cursor
          ? sql.listAfter.all(bind(cursor.createdAt, cursor.id, fetchLimit))
          : sql.list.all(bind(fetchLimit));
      },
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
