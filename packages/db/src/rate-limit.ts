import { sql } from "drizzle-orm";
import type { Database } from "./client";

/** Ventana fija: true si todavía hay cupo. Atómico en Postgres (sirve con varias instancias de Vercel). */
export async function takeRateLimit(db: Database, key: string, limit: number, windowSec: number): Promise<boolean> {
  const [row] = await db.execute<{ count: number }>(sql`
    insert into rate_limits (key, window_start, count)
    values (${key}, to_timestamp(floor(extract(epoch from now()) / ${windowSec}) * ${windowSec}), 1)
    on conflict (key, window_start) do update set count = rate_limits.count + 1
    returning count
  `);
  // Limpieza perezosa de ventanas viejas; las más largas son de una semana (barato: índice por PK).
  if (Math.random() < 0.02) await db.execute(sql`delete from rate_limits where window_start < now() - interval '8 days'`);
  return (row?.count ?? 0) <= limit;
}
