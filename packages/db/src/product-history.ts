import { compactHistory, parseQuery, sameOffer, priceCard, solotodoHistory, solotodoSearch, type AdapterContext, type SoloTodoOffer } from "@rastreador/core";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Database } from "./client";
import * as schema from "./schema";
import { importSoloTodoHistory, politeSoloTodo } from "./solotodo";

/*
 * Historial previo de un producto recién seguido, de todas las fuentes que lo permiten:
 * - SoloTodo: el de cada tienda que sigue (queda como historial propio) y el de otras tiendas que venden el mismo.
 * - Canales de Telegram: lo publicado y el "Precio histórico" que traen los mensajes (deal_prices, se lee al mostrar).
 * - El más bajo registrado que ya trajo el buscador (Apify).
 * Knasta bloquea a los programas (403): solo se ofrece el link.
 */

const OTHER_STORES = 4;
const cleanTitle = (t: string) => t.replace(/^Pendiente:\s*/, "").trim();
const UA = process.env.WORKER_USER_AGENT || "RastreadorPreciosPersonal/0.1 (uso personal; seguimiento de precios)";
const httpContext: AdapterContext = {
  fetch: (u, init) => fetch(u, { ...init, headers: { "user-agent": UA, ...(init?.headers as Record<string, string>) }, signal: AbortSignal.timeout(10_000) }),
};

export interface HistoryResult {
  /** Puntos sumados a las tiendas que sigue, y tiendas de referencia agregadas. */
  own: number;
  others: number;
}

export async function bringHistory(db: Database, productId: string, ctx: AdapterContext = httpContext, gapMs = 250): Promise<HistoryResult> {
  const out: HistoryResult = { own: 0, others: 0 };
  const l = schema.listings;
  const listings = await db.select().from(l).where(and(eq(l.productId, productId), eq(l.status, "active")));
  if (!listings.length) return out;
  const api = politeSoloTodo(ctx, gapMs);
  // El nombre de una ficha ya leída describe mejor que el que se saca del link.
  const best = [...listings].sort((a, b) => Number(a.title.startsWith("Pendiente")) - Number(b.title.startsWith("Pendiente")))[0]!;
  const offers = await findOffers(cleanTitle(best.title), listings.map((x) => x.url), api);

  const products = new Set<number>();
  for (const x of listings) {
    const hit = offers.find((o) => o.url === x.url);
    if (hit?.solotodoProductId) products.add(hit.solotodoProductId);
    const entity = x.solotodoEntityId ?? hit?.solotodoEntityId;
    if (!entity) continue;
    if (!x.solotodoEntityId) await db.update(l).set({ solotodoEntityId: entity, solotodoCheckedAt: new Date() }).where(eq(l.id, x.id));
    // Una tienda que falla no frena a las demás; el worker la reintenta.
    out.own += await importSoloTodoHistory(db, x.id, entity, api).catch(() => 0);
  }
  // Sin link exacto: solo si el nombre es claramente el mismo producto.
  if (!products.size) {
    const same = offers.find((o) => sameOffer({ title: cleanTitle(best.title) }, { title: o.title, brand: o.brand }));
    if (same?.solotodoProductId) products.add(same.solotodoProductId);
  }
  const mine = new Set(listings.map((x) => x.storeId));
  const others = new Map<string, SoloTodoOffer>();
  for (const o of offers)
    if (o.solotodoProductId && products.has(o.solotodoProductId) && !mine.has(o.storeId) && o.sellerType !== "third_party" && !others.has(o.storeId)) others.set(o.storeId, o);
  const names = others.size ? new Map((await db.select({ id: schema.stores.id, name: schema.stores.name }).from(schema.stores).where(inArray(schema.stores.id, [...others.keys()]))).map((s) => [s.id, s.name])) : new Map<string, string>();
  const since = new Date(Date.now() - 365 * 86_400_000);
  for (const o of [...others.values()].slice(0, OTHER_STORES)) {
    const regs = await solotodoHistory(o.solotodoEntityId, api, since).catch(() => []);
    const store = names.get(o.storeId) ?? o.storeId;
    const days = new Map<string, number>();
    for (const p of compactHistory(regs, 0)) {
      if (!p.priceNormal || p.stockStatus !== "in_stock") continue;
      const day = p.observedAt.toLocaleDateString("en-CA", { timeZone: "America/Santiago" });
      days.set(day, Math.min(p.priceNormal, days.get(day) ?? Infinity));
    }
    if (!days.size) continue;
    await saveRefs(db, productId, [...days].map(([day, price]) => ({ source: "solotodo" as const, store, day, price })));
    out.others++;
  }
  await db.update(schema.products).set({ historyTriedAt: new Date() }).where(eq(schema.products.id, productId));
  return out;
}

/** Busca por el nombre y, si ninguna publicación calza, por marca y modelo. */
async function findOffers(title: string, urls: string[], api: AdapterContext): Promise<SoloTodoOffer[]> {
  if (title.length < 4) return [];
  const q = parseQuery(title);
  const found: SoloTodoOffer[] = [];
  for (const text of new Set([title.slice(0, 80), q.models.length ? [q.tokens.find((t) => !/\d/.test(t)), ...q.models.slice(0, 2)].filter(Boolean).join(" ") : title.split(/\s+/).slice(0, 5).join(" ")])) {
    found.push(...(await solotodoSearch(text, api, 8)));
    if (found.some((o) => urls.includes(o.url) || sameOffer({ title }, { title: o.title, brand: o.brand }))) break;
  }
  return found;
}

type Ref = Pick<typeof schema.priceRefs.$inferInsert, "source" | "store" | "day" | "price">;

export async function saveRefs(db: Database, productId: string, refs: Ref[]): Promise<void> {
  const r = schema.priceRefs;
  const ok = refs.filter((x) => Number.isInteger(x.price) && x.price >= 100 && x.price < 100_000_000 && /^20\d{2}-\d{2}-\d{2}$/.test(x.day) && !Number.isNaN(Date.parse(x.day)) && Date.parse(x.day) <= Date.now() + 86_400_000);
  for (let i = 0; i < ok.length; i += 400)
    await db
      .insert(r)
      .values(ok.slice(i, i + 400).map((x) => ({ productId, ...x, store: x.store.slice(0, 60) })))
      .onConflictDoUpdate({ target: [r.productId, r.source, r.store, r.day], set: { price: sql`least(${r.price}, excluded.price)` } });
}

export interface RefSeries {
  id: string;
  /** "Paris (SoloTodo)", "Tus canales de Telegram"… */
  name: string;
  source: "solotodo" | "registro" | "canales";
  points: { day: string; price: number }[];
}

/** Todo lo que se sabe del producto fuera de las tiendas que sigue, listo para el gráfico. */
export async function referenceHistory(db: Database, productId: string, listings: { url: string; title: string; storeName: string }[]): Promise<RefSeries[]> {
  const r = schema.priceRefs;
  const keys = [
    ...new Set(
      listings.flatMap((x) => {
        const title = cleanTitle(x.title);
        return priceCard({ text: title, previewTitle: title, links: [x.url], storeLinks: [{ url: x.url, storeName: x.storeName }], postedAt: new Date() }).keys;
      }),
    ),
  ];
  const [refs, posted] = await Promise.all([
    db.select({ source: r.source, store: r.store, day: r.day, price: r.price }).from(r).where(eq(r.productId, productId)).orderBy(r.day),
    keys.length
      ? (db.execute(sql`select day::text as day, min(price)::int as price from deal_prices where key in (${sql.join(keys.map((k) => sql`${k}::bigint`), sql`, `)}) and day > now() - interval '2 years' group by day order by day limit 400`) as unknown as Promise<{ day: string; price: number }[]>)
      : [],
  ]);
  const out = new Map<string, RefSeries>();
  for (const x of refs) {
    const id = `ref:${x.source}:${x.store}`;
    const s = out.get(id) ?? { id, source: x.source, name: x.source === "solotodo" ? `${x.store} (SoloTodo)` : `${x.store}: más bajo registrado`, points: [] };
    s.points.push({ day: x.day, price: x.price });
    out.set(id, s);
  }
  if (posted.length) out.set("ref:canales", { id: "ref:canales", source: "canales", name: "Canales de Telegram", points: [...posted] });
  return [...out.values()];
}

/** Productos seguidos a los que nunca se les buscó historial (los de antes, o si falló al agregarlos). */
export async function historyPass(db: Database, ctx: AdapterContext, limit = 12): Promise<{ products: number; points: number; errors: number }> {
  const sum = { products: 0, points: 0, errors: 0 };
  const p = schema.products;
  const rows = await db
    .select({ id: p.id })
    .from(p)
    .where(and(isNull(p.historyTriedAt), sql`exists (select 1 from watches w where w.product_id = ${p.id} and w.active)`))
    .orderBy(sql`${p.createdAt} desc`)
    .limit(limit);
  for (const x of rows) {
    try {
      const r = await bringHistory(db, x.id, ctx, 800);
      sum.products++;
      sum.points += r.own;
    } catch {
      sum.errors++;
      // SoloTodo caído: no se insiste en esta pasada.
      if (sum.errors >= 2) break;
    }
  }
  return sum;
}
