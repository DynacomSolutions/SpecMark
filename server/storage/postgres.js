import pg from 'pg';
import { prepareEvent, queries, schema } from './schema.js';

export async function openPostgres(connectionString) {
  let url;
  try {
    url = new URL(connectionString);
  } catch {
    throw new Error('SPECMARK_DATABASE_URL must be a PostgreSQL URL');
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
    throw new Error('SPECMARK_DATABASE_URL must be a PostgreSQL URL');
  }

  const pool = new pg.Pool({ connectionString });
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
    });
  } catch (error) {
    await pool.end();
    throw error;
  }

  return {
    create: (id, createdAt, initialSnapshot, snapshot) => pool.query(queries.create, [id, createdAt, initialSnapshot, snapshot]),
    save: async (id, snapshot) => (await pool.query(queries.save, [id, snapshot])).rowCount,
    append(id, payload) {
      return transaction('BEGIN', async (client) => {
        const { rows: [row] } = await client.query(queries.reserveSequence, [id]);
        const event = prepareEvent(row, payload);
        await client.query(queries.insertEvent, [id, event.sequence, event.occurred_at, event.payload]);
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
    list: async () => (await pool.query(queries.list)).rows,
    close: () => pool.end(),
  };
}
