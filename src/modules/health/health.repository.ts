import { db } from '../../config/database';

export async function pingDatabase(): Promise<void> {
  await db.query('SELECT 1');
}
