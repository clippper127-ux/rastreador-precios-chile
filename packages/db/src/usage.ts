import { serpapiLeft } from "@rastreador/core";
import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import net from "node:net";
import { shoppingProvider } from "./ai-keys";
import type { Transport } from "./alerts";
import type { Database } from "./client";
import { takeRateLimit } from "./rate-limit";
import * as schema from "./schema";

/*
 * Consumo de los planes gratis. Supabase no entrega el tráfico de salida por SQL, así que cada programa cuenta los
 * bytes que recibe de la base (lo mismo que Supabase cobra) y los suma por día en usage_daily.
 */

export const LIMITS = { egressBytes: 5e9, dbBytes: 500e6 };

interface Counter {
  ports: Set<number>;
  sockets: Set<net.Socket>;
  /** Bytes de conexiones ya cerradas, y bytes ya anotados. */
  closed: number;
  counted: number;
  installed: boolean;
}
/** Uno por proceso: Next puede cargar este módulo más de una vez y contaría doble. */
const store = globalThis as { __dbTraffic?: Counter };
const c = (store.__dbTraffic ??= { ports: new Set(), sockets: new Set(), closed: 0, counted: 0, installed: false });

/** Empieza a contar los bytes que llegan por ese puerto (el de la base) en este proceso. */
export function countDbTraffic(port: number): void {
  c.ports.add(port);
  if (c.installed) return;
  c.installed = true;
  const connect = net.Socket.prototype.connect as (...args: unknown[]) => net.Socket;
  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
    const first = Array.isArray(args[0]) ? (args[0] as unknown[])[0] : args[0];
    const port = Number(typeof first === "object" && first ? (first as { port?: unknown }).port : first);
    if (c.ports.has(port) && !c.sockets.has(this)) {
      c.sockets.add(this);
      this.once("close", () => {
        c.closed += this.bytesRead;
        c.sockets.delete(this);
      });
    }
    return connect.apply(this, args);
  } as typeof net.Socket.prototype.connect;
}

const received = () => c.closed + [...c.sockets].reduce((n, s) => n + s.bytesRead, 0);
/** Bytes recibidos que aún no se han anotado. */
export const pendingTraffic = () => received() - c.counted;

/** Anota lo recibido desde la última vez. Nunca falla: es solo una medición. */
export async function saveTraffic(db: Database, source: string, minBytes = 0): Promise<number> {
  const bytes = pendingTraffic();
  if (bytes <= minBytes) return 0;
  c.counted += bytes;
  await db
    .execute(
      sql`insert into usage_daily (day, source, bytes) values ((now() at time zone 'UTC')::date, ${source}, ${bytes})
        on conflict (day, source) do update set bytes = usage_daily.bytes + excluded.bytes`,
    )
    .catch(() => {
      c.counted -= bytes;
    });
  return bytes;
}

export interface UsageReport {
  /** Tamaño de la base. */
  dbBytes: number;
  /** Medido en los últimos 30 días y en cuántos días hay datos. */
  last30: number;
  days: number;
  /** A este ritmo (promedio de hasta 7 días completos), cuánto sería en un mes. Sin un día completo: undefined. */
  monthly?: number;
  bySource: { source: string; bytes: number }[];
}

export async function usageReport(db: Database): Promise<UsageReport> {
  const [size, rows] = await Promise.all([
    db.execute(sql`select pg_database_size(current_database())::float8 as bytes`) as unknown as Promise<{ bytes: number }[]>,
    db.execute(sql`select day::text as day, source, bytes::float8 as bytes from usage_daily where day > (now() at time zone 'UTC')::date - 30`) as unknown as Promise<{ day: string; source: string; bytes: number }[]>,
  ]);
  return buildReport(size[0]?.bytes ?? 0, [...rows], new Date().toISOString().slice(0, 10));
}

export function buildReport(dbBytes: number, rows: { day: string; source: string; bytes: number }[], today: string): UsageReport {
  const days = [...new Set(rows.map((r) => r.day))].sort();
  // El primer día y el de hoy están incompletos: no sirven para el promedio.
  const full = days.filter((d) => d !== today && d !== days[0]).slice(-7);
  const sum = (list: typeof rows) => list.reduce((n, r) => n + r.bytes, 0);
  const sources = new Map<string, number>();
  for (const r of rows) sources.set(r.source, (sources.get(r.source) ?? 0) + r.bytes);
  return {
    dbBytes,
    last30: sum(rows),
    days: days.length,
    ...(full.length && { monthly: (sum(rows.filter((r) => full.includes(r.day))) / full.length) * 30 }),
    bySource: [...sources].map(([source, bytes]) => ({ source, bytes })).sort((a, b) => b.bytes - a.bytes),
  };
}

const gb = (n: number) => `${(n / 1e9).toLocaleString("es-CL", { maximumFractionDigits: 1 })} GB`;
const mb = (n: number) => `${Math.round(n / 1e6).toLocaleString("es-CL")} MB`;

/** Qué avisar. Con margen: al 80 % todavía hay tiempo de hacer algo. */
export function usageWarnings(r: UsageReport, googleLeft?: number): { id: string; text: string }[] {
  const out: { id: string; text: string }[] = [];
  if (r.last30 >= LIMITS.egressBytes * 0.8) out.push({ id: "salida", text: `📤 Tráfico de Supabase: ${gb(r.last30)} en 30 días (el plan gratis incluye ${gb(LIMITS.egressBytes)} al mes).` });
  else if (r.monthly && r.monthly >= LIMITS.egressBytes * 0.8) out.push({ id: "ritmo", text: `📤 Tráfico de Supabase: a este ritmo serían ${gb(r.monthly)} al mes (el plan gratis incluye ${gb(LIMITS.egressBytes)}).` });
  if (r.dbBytes >= LIMITS.dbBytes * 0.8) out.push({ id: "base", text: `🗄️ La base de datos ocupa ${mb(r.dbBytes)} de ${mb(LIMITS.dbBytes)}.` });
  if (googleLeft != null && googleLeft < 25) out.push({ id: "google", text: `🔎 Google Shopping: te quedan ${googleLeft} búsquedas gratis este mes.` });
  return out;
}

/** Una vez al día: si algo se acerca a su límite, avisa a quien administra (cada aviso, máx. una vez por semana). */
export async function checkUsage(db: Database, appUrl: string, transport: Transport): Promise<number> {
  if (!(await takeRateLimit(db, "consumo-diario", 1, 86_400))) return 0;
  const p = schema.profiles;
  const linked = await db.select({ id: p.id, chat: p.telegramChatId, admin: p.isAdmin }).from(p).where(and(isNotNull(p.telegramChatId), eq(p.pauseAlerts, false))).orderBy(asc(p.createdAt));
  // Administradores; si nadie está marcado, la primera cuenta (quien instaló la app).
  const to = linked.some((x) => x.admin) ? linked.filter((x) => x.admin) : linked.slice(0, 1);
  if (!to.length) return 0;
  const report = await usageReport(db);
  let sent = 0;
  for (const person of to) {
    const google = await shoppingProvider(db, person.id).catch(() => undefined);
    const left = google ? await serpapiLeft(google).catch(() => undefined) : undefined;
    const fresh: string[] = [];
    for (const w of usageWarnings(report, left)) if (await takeRateLimit(db, `consumo:${w.id}:${person.id}`, 1, 7 * 86_400)) fresh.push(w.text);
    if (!fresh.length) continue;
    await transport.telegram(person.chat!, `⚠️ Un plan gratis se acerca a su límite\n\n${fresh.join("\n")}\n\nDetalle: ${appUrl.replace(/\/+$/, "")}/estado`);
    sent++;
  }
  return sent;
}
