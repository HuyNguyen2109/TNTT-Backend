import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { env } from '../config/env';
import { logger } from '../utils/logger';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'migrations');
const MIGRATION_LOCK_ID = 727274;

async function runMigrations(): Promise<void> {
  const pool = new Pool({ connectionString: env.DATABASE_URL });
  let client: PoolClient | undefined;

  try {
    client = await pool.connect();
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    const files = (await readdir(MIGRATIONS_DIR))
      .filter((file) => file.endsWith('.sql'))
      .sort();

    for (const file of files) {
      const applied = await client.query('SELECT 1 FROM schema_migrations WHERE name = $1', [file]);
      if ((applied.rowCount ?? 0) > 0) {
        logger.info({ migration: file }, 'Migration already applied');
        continue;
      }

      const sql = await readFile(path.join(MIGRATIONS_DIR, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
        await client.query('COMMIT');
        logger.info({ migration: file }, 'Migration applied');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
  } finally {
    if (client) {
      try {
        await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_ID]);
      } catch {
        // Connection may already be broken; releasing/ending below still runs.
      }
      client.release();
    }
    await pool.end();
  }
}

runMigrations()
  .then(() => {
    logger.info('Migrations complete');
  })
  .catch((error: unknown) => {
    logger.fatal({ err: error }, 'Migration failed');
    process.exitCode = 1;
  });
