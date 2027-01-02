import { closeSync, constants, fstatSync, mkdirSync, openSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { prepareEvent, queries, schema } from './schema.js';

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
    transaction('BEGIN IMMEDIATE', () => db.exec(schema));
    const sqliteQueries = {
      create: queries.create,
      save: queries.save,
      reserveSequence: queries.reserveSequence,
      reserveTerminal: queries.reserveTerminal,
      insertEvent: queries.insertEvent,
      run: queries.run,
      events: queries.events,
      list: queries.listSqlite,
      listAfter: queries.listSqliteAfter,
    };
    const sql = Object.fromEntries(Object.entries(sqliteQueries).map(([name, query]) => [name, db.prepare(query)]));
    const bind = (...values) => Object.fromEntries(values.map((value, i) => [`$${i + 1}`, value]));

    function insertEvent(id, payload, terminal) {
      const reservation = terminal ? sql.reserveTerminal : sql.reserveSequence;
      const event = prepareEvent(reservation.get(bind(id)), payload);
      sql.insertEvent.run(bind(id, event.sequence, event.occurred_at, event.payload));
      return event;
    }

    return {
      create(id, createdAt, initialSnapshot, snapshot, payloads) {
        return transaction('BEGIN IMMEDIATE', () => {
          sql.create.run(bind(id, createdAt, initialSnapshot, snapshot));
          return payloads.map(payload => insertEvent(id, payload));
        });
      },
      save: (id, snapshot) => sql.save.run(bind(id, snapshot)).changes,
      append(id, payload, snapshotForEvent, terminal) {
        return transaction('BEGIN IMMEDIATE', () => {
          const event = insertEvent(id, payload, terminal);
          if (snapshotForEvent && sql.save.run(bind(id, snapshotForEvent(event))).changes !== 1) {
            throw new Error('Run does not exist');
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
