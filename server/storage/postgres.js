import { X509Certificate } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import pg from 'pg';
import {
  BACKFILL_BATCH_SIZE,
  buildRunSummary,
  mergeRunSummary,
  prepareEvent,
  queries,
  schema,
} from './schema.js';

async function postgresConfig(connectionString, production) {
  let url;
  try {
    if (typeof connectionString !== 'string' || !/^postgres(?:ql)?:\/\//i.test(connectionString)
      || decodeURI(connectionString).includes('\0')) {
      throw new Error('Invalid URL');
    }
    url = new URL(connectionString);
  } catch {
    throw new Error('SPECMARK_DATABASE_URL must be a PostgreSQL URL');
  }
  if (!production) return { connectionString };

  const params = url.searchParams;
  const [sslMode, ...extraModes] = params.getAll('sslmode');
  const [caPath, ...extraCAs] = params.getAll('sslrootcert');
  if (sslMode !== 'verify-full' || !caPath || extraModes.length || extraCAs.length
    || ['ssl', 'sslcert', 'sslkey'].some((key) => params.has(key))) {
    throw new Error('SPECMARK_DATABASE_URL must use verify-full TLS with a readable CA');
  }

  const host = params.get('host') || decodeURIComponent(url.hostname);
  if (!host || /[\/\\\s,]/.test(host) || params.getAll('host').length > 1) {
    throw new Error('SPECMARK_DATABASE_URL must specify a TCP host for verify-full TLS');
  }

  let ca;
  try {
    if (!(await stat(caPath)).isFile()) throw new Error('CA is not a file');
    ca = await readFile(caPath, 'utf8');
    new X509Certificate(ca);
  } catch {
    throw new Error('SPECMARK_DATABASE_URL must use verify-full TLS with a readable CA');
  }

  // pg gives URL-derived TLS settings precedence over the explicit ssl object.
  params.delete('sslmode');
  params.delete('sslrootcert');
  // pg derives ssl=true from direct negotiation even without other URL TLS options.
  const sslnegotiation = params.getAll('sslnegotiation').at(-1);
  params.delete('sslnegotiation');
  return {
    connectionString: url.href,
    ssl: { ca, rejectUnauthorized: true },
    sslnegotiation,
  };
}

export async function openPostgres(connectionString, { production = false } = {}) {
  const pool = new pg.Pool(await postgresConfig(connectionString, production));
  // pg drops failed idle clients and replaces them on demand.
  pool.on('error', () => {});

  async function transaction(begin, work) {
    const client = await pool.connect();
    let unusable;
    try {
      await client.query(begin);
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        unusable = rollbackError;
      }
      throw error;
    } finally {
      client.release(unusable);
    }
  }

  try {
    await transaction('BEGIN', async (client) => {
      // Serialise schema initialisation when multiple app instances start together.
      await client.query("SELECT pg_advisory_xact_lock(hashtext('specmark.storage.schema'))");
      await client.query(schema);
      await client.query('ALTER TABLE specmark_runs ADD COLUMN IF NOT EXISTS summary TEXT');
      await client.query('ALTER TABLE specmark_runs ADD COLUMN IF NOT EXISTS summary_sequence BIGINT');
    });
    for (;;) {
      const updated = await transaction('BEGIN', async (client) => {
        const { rows = [] } = (await client.query(queries.listMissingSummaryPostgres, [BACKFILL_BATCH_SIZE])) ?? {};
        for (const row of rows) {
          const summary = buildRunSummary(JSON.parse(row.initial_snapshot), JSON.parse(row.snapshot), row.created_at);
          await client.query(queries.updateSummary, [row.id, summary]);
        }
        return rows.length;
      });
      if (updated < BACKFILL_BATCH_SIZE) break;
    }
  } catch (error) {
    await pool.end();
    if (production) throw new Error('Unable to initialise PostgreSQL storage');
    throw error;
  }

  async function insertEvent(client, id, payload, terminal) {
    const { rows: [row] } = await client.query(terminal ? queries.reserveTerminal : queries.reserveSequence, [id]);
    const event = prepareEvent(row, payload);
    await client.query(queries.insertEvent, [id, event.sequence, event.occurred_at, event.payload]);
    return { event, reserved: row };
  }

  return {
    create(id, createdAt, initialSnapshot, snapshot, payloads, summary) {
      const computedSummary = summary ?? buildRunSummary(JSON.parse(initialSnapshot), JSON.parse(snapshot), createdAt);
      return transaction('BEGIN', async (client) => {
        await client.query(queries.create, [id, createdAt, initialSnapshot, snapshot, computedSummary]);
        const events = [];
        for (const payload of payloads) events.push((await insertEvent(client, id, payload)).event);
        return events;
      });
    },
    async save(id, snapshot, summary) {
      if (summary !== undefined) {
        return (await pool.query(queries.save, [id, snapshot, summary])).rowCount;
      }
      return transaction('BEGIN', async (client) => {
        const { rows: [existing] = [] } = (await client.query(queries.summaryForUpdatePostgres, [id])) ?? {};
        if (!existing) return 0;
        const nextSummary = mergeRunSummary(existing.summary, existing.initial_snapshot, existing.created_at, JSON.parse(snapshot));
        return (await client.query(queries.save, [id, snapshot, nextSummary])).rowCount;
      });
    },
    append(id, payload, snapshotForEvent, terminal) {
      return transaction('BEGIN', async (client) => {
        const { event, reserved } = await insertEvent(client, id, payload, terminal);
        if (snapshotForEvent) {
          const derived = snapshotForEvent(event);
          const nextSnapshot = typeof derived === 'string' ? derived : derived.snapshot;
          const nextSummary = typeof derived === 'string'
            ? mergeRunSummary(reserved.summary, null, reserved.created_at, JSON.parse(nextSnapshot))
            : derived.summary ?? mergeRunSummary(reserved.summary, null, reserved.created_at, JSON.parse(nextSnapshot));
          const result = await client.query(queries.save, [id, nextSnapshot, nextSummary]);
          if (result.rowCount !== 1) throw new Error('Run does not exist');
        }
        return event;
      });
    },
    get(id) {
      return transaction('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', async (client) => {
        const { rows: [run] } = await client.query(queries.run, [id]);
        if (!run) return undefined;
        const { rows: events } = await client.query(queries.events, [id]);
        return { run, events };
      });
    },
    list: async ({ limit, cursor } = {}) => {
      const fetchLimit = limit + 1;
      const result = cursor
        ? await pool.query(queries.listAfter, [cursor.createdAt, cursor.id, fetchLimit])
        : await pool.query(queries.list, [fetchLimit]);
      return result.rows;
    },
    close: () => pool.end(),
  };
}
