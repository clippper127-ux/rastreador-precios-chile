import { connect, type Socket } from "node:net";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";
import { countDbTraffic } from "./usage";

export type Database = ReturnType<typeof createDb>;

/**
 * Conexión que se corta sola si pasa `ms` sin que llegue ni salga nada. A veces la base deja de contestar por una
 * conexión que sigue "abierta": su consulta esperaba para siempre y, al juntarse varias, ninguna página cargaba.
 */
function silentSocket(ms: number) {
  return (o: { host: string[]; port: number[] }) =>
    new Promise<Socket>((resolve, reject) => {
      const host = o.host[0]!;
      const s = connect(o.port[0]!, host);
      s.setTimeout(ms, () => s.destroy(new Error("La base de datos no respondió a tiempo.")));
      s.once("error", reject);
      // `host` lo usa postgres.js para el certificado.
      s.once("connect", () => {
        s.off("error", reject);
        resolve(Object.assign(s, { host }));
      });
    });
}

/**
 * Conexión directa (rol `postgres`): se salta RLS. Úsala solo en el servidor y filtra
 * siempre por usuario con `forUser()`. Nunca la expongas al navegador.
 *
 * En Vercel usa la URL del "transaction pooler" de Supabase (puerto 6543): por eso `prepare: false`.
 */
export function createDb(url = process.env.DATABASE_URL, opts: { max?: number; silenceMs?: number } = {}) {
  if (!url) throw new Error("Falta DATABASE_URL. Revisa .env (ver .env.example).");
  // Vercel congela el servidor entre visitas: una conexión que quedó dormida puede estar cortada y dejar la página
  // esperando. Por eso se cierran a los 20 s sin uso y se renuevan cada 5 min.
  // fetch_types: false → no baja el catálogo de tipos (~400 filas) en cada conexión nueva; cuenta para los 5 GB de
  // salida gratis de Supabase. Drizzle convierte las columnas arreglo por su cuenta; en SQL directo (db.execute)
  // un arreglo llegaría como texto: ahí se usa json_agg en vez de array_agg.
  countDbTraffic(Number(new URL(url).port || 5432));
  const client = postgres(url, { prepare: false, fetch_types: false, max: opts.max ?? 5, idle_timeout: 20, max_lifetime: 300, connect_timeout: 10, ...(opts.silenceMs && { socket: silentSocket(opts.silenceMs) }) });
  return drizzle(client, { schema });
}

let cached: Database | undefined;
let usedAt = 0;
/** Sin uso por este rato, se parte con conexiones nuevas. */
const STALE_MS = 15_000;

/** Instancia compartida por proceso (evita abrir conexiones nuevas en cada request en dev). */
export function getDb(): Database {
  // Ninguna consulta de una página tarda tanto. Los procesos largos (createDb) no llevan este corte.
  // Vercel congela el servidor entre visitas: al despertar, las conexiones de antes suelen estar muertas y la primera
  // consulta se perdía. Las viejas no se cierran aquí (otra tarea puede seguir usándolas): se cortan solas.
  if (Date.now() - usedAt > STALE_MS) cached = undefined;
  usedAt = Date.now();
  cached ??= createDb(undefined, { silenceMs: 10_000 });
  return cached;
}
