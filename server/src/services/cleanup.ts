import { pool } from '../db/pool.js';

export interface CleanupResult {
  deleted: number;
  errors: number;
}

export async function runCleanupJob(): Promise<CleanupResult> {
  // Local storage doesn't have expiring files - no cleanup needed
  console.log('Cleanup job: No action needed for local storage');
  return { deleted: 0, errors: 0 };
}

export async function cleanupDeletedSongs(): Promise<number> {
  // Clean up songs without audio that are older than 7 days (SQLite syntax)
  const result = await pool.query(
    `DELETE FROM songs
     WHERE audio_url IS NULL
       AND created_at < datetime('now', '-7 days')
     RETURNING id`
  );

  const count = result.rowCount || 0;
  if (count > 0) {
    console.log(`Cleaned up ${count} orphaned songs`);
  }
  return count;
}

/**
 * Fail jobs that a shutdown interrupted.
 *
 * Generation state lives in memory; the database only records where a job got
 * to. So a restart during a render leaves rows claiming `queued` or `running`
 * for work no process is doing. Until something polls them they sit there
 * forever, and the UI keeps showing a spinner for a track that will never
 * arrive. Polling one used to resolve it as "Job not found", which is true of
 * the in-memory map but tells the user nothing about what happened.
 *
 * Marking them failed at startup is honest and terminal. They are not requeued:
 * a crash during generation would otherwise retry on every boot, and the person
 * who asked for the track is better placed than we are to decide whether they
 * still want it.
 */
export async function failInterruptedJobs(): Promise<number> {
  const result = await pool.query(
    `UPDATE generation_jobs
        SET status = 'failed',
            error = 'Interrupted by a server restart. The track was not finished — generate it again.',
            updated_at = datetime('now')
      WHERE status IN ('queued', 'running', 'processing')
      RETURNING id`
  );

  const count = result.rowCount || 0;
  if (count > 0) {
    console.log(`Marked ${count} job(s) as failed: interrupted by a restart`);
  }
  return count;
}
