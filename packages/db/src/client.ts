import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";
import { countDbTraffic } from "./usage";

export type Database = ReturnType<typeof createDb>;

/**
 * Conexión directa (rol `postgres`): se salta RLS. Úsala solo en el servidor y filtra
 * siempre por usuario con `forUser()`. Nunca la expongas al navegador.
 *
 * En Vercel usa la URL del "transaction pooler" de Supabase (puerto 6543): por eso `prepare: false`.
 */
export function createDb(url = process.env.DATABASE_URL, opts: { max?: number } = {}) {
  if (!url) throw new Error("Falta DATABASE_URL. Revisa .env (ver .env.example).");
  // Vercel congela el servidor entre visitas: una conexión que quedó dormida puede estar cortada y dejar la página
  // esperando. Por eso se cierran a los 20 s sin uso y se renuevan cada 5 min.
  // fetch_types: false → no baja el catálogo de tipos (~400 filas) en cada conexión nueva; cuenta para los 5 GB de
  // salida gratis de Supabase. Drizzle convierte las columnas arreglo por su cuenta; en SQL directo (db.execute)
  // un arreglo llegaría como texto: ahí se usa json_agg en vez de array_agg.
  countDbTraffic(Number(new URL(url).port || 5432));
  const client = postgres(url, { prepare: false, fetch_types: false, max: opts.max ?? 5, idle_timeout: 20, max_lifetime: 300, connect_timeout: 10 });
  return drizzle(client, { schema });
}

let cached: Database | undefined;

/** Instancia compartida por proceso (evita abrir conexiones nuevas en cada request en dev). */
export function getDb(): Database {
  cached ??= createDb();
  return cached;
}
