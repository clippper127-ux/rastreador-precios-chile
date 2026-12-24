import { formatCLP, matchesRequest, type DealRequest } from "@rastreador/core";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "./client";
import * as schema from "./schema";

/* Pedidos de cada persona ("avísame si sale una freidora bajo $40.000"), desde el bot o la página Radar. */

export const REQUESTS_MAX = 20;
const r = schema.dealRequests;

export const requestText = (x: { query: string; maxPrice?: number | null }) => `${x.query}${x.maxPrice ? ` bajo ${formatCLP(x.maxPrice)}` : ""}`;

export async function listRequests(db: Database, userId: string) {
  return db.select().from(r).where(eq(r.userId, userId)).orderBy(desc(r.createdAt));
}

/** Guarda el pedido (el mismo producto con otro precio lo actualiza). null = ya tiene el máximo. */
export async function addRequest(db: Database, userId: string, q: DealRequest): Promise<typeof r.$inferSelect | null> {
  const query = q.query.toLowerCase();
  const mine = await listRequests(db, userId);
  if (mine.length >= REQUESTS_MAX && !mine.some((x) => x.query === query)) return null;
  const [row] = await db
    .insert(r)
    .values({ userId, query, maxPrice: q.maxPrice ?? null })
    .onConflictDoUpdate({ target: [r.userId, r.query], set: { maxPrice: q.maxPrice ?? null, createdAt: new Date() } })
    .returning();
  return row!;
}

export async function removeRequest(db: Database, userId: string, id: number): Promise<string | undefined> {
  const [row] = await db.delete(r).where(and(eq(r.id, id), eq(r.userId, userId))).returning();
  return row && requestText(row);
}

/** Lo que ya salió en sus grupos en los últimos 2 días y cumple el pedido (para responder al tiro). */
export async function recentForRequest(db: Database, userId: string, q: DealRequest, limit = 3) {
  const p = schema.dealPosts;
  const s = schema.dealSubscriptions;
  const channels = await db.select({ id: s.channelId }).from(s).where(and(eq(s.userId, userId), eq(s.enabled, true)));
  if (!channels.length) return [];
  // Primer filtro en la base (la palabra más larga, sin su final: "freidoras" ≈ "freidora"); el exacto, aquí.
  const word = q.query.split(/\s+/).sort((a, b) => b.length - a.length)[0]!;
  const stem = word.length > 5 ? word.slice(0, -2) : word;
  const rows = await db
    .select({ title: p.title, price: p.priceNow, store: p.store, links: p.links, storeLinks: p.storeLinks, postedAt: p.postedAt })
    .from(p)
    .where(
      and(
        inArray(p.channelId, channels.map((c) => c.id)),
        sql`${p.postedAt} > now() - interval '2 days'`,
        sql`translate(lower(${p.title}), 'áéíóúü', 'aeiouu') like ${`%${stem.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[\\%_]/g, "")}%`}`,
        q.maxPrice ? sql`${p.priceNow} <= ${q.maxPrice}` : undefined,
        sql`not ('agotada' = any(${p.flags}))`,
      ),
    )
    .orderBy(desc(p.postedAt))
    .limit(60);
  const seen = new Set<string>();
  return rows
    .filter((x) => matchesRequest(q, x))
    .sort((a, b) => (a.price ?? Infinity) - (b.price ?? Infinity))
    .filter((x) => !seen.has(x.title!) && !!seen.add(x.title!))
    .slice(0, limit);
}
