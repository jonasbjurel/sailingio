import { Pool } from 'pg';

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

export async function query<T = any>(text: string, params?: any[]): Promise<T[]> {
  const res = await pool.query(text, params);
  return res.rows as T[];
}

export async function ensureKpiSchema(): Promise<void> {
  await query(`
    CREATE TABLE IF NOT EXISTS kpi_metrics (
      id BIGSERIAL PRIMARY KEY,
      recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      cpu_load DOUBLE PRECISION NOT NULL,
      free_mem_mb BIGINT NOT NULL,
      free_disk_mb BIGINT NOT NULL,
      logged_in_users INT NOT NULL,
      active_events INT NOT NULL,
      active_bots INT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_kpi_metrics_recorded_at ON kpi_metrics (recorded_at);
  `);
}
