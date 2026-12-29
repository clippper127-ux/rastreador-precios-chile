import { tokenize, type ParsedQuery, type SearchResult } from "@rastreador/core";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import type { Database } from "./client";
import * as schema from "./schema";

const t = schema.storeItems;

/** Guarda una página del listado: lo que ya estaba se actualiza. */
export async function saveStoreItems(db: Database, items: SearchResult[]): Promise<void> {
  const rows = [...new Map(items.map((i) => [i.url, i])).values()].flatMap((i) =>
    i.priceNormal == null
      ? []
      : [{ url: i.url, storeId: i.storeId, title: i.title, sku: i.sku ?? null, imageUrl: i.imageUrl ?? null, search: ` ${tokenize(i.title).join(" ")} `, priceNormal: i.priceNormal, priceOffer: i.priceOffer ?? null, inStock: i.stockStatus !== "out_of_stock" }],
  );
  if (!rows.length) return;
  await db
    .insert(t)
    .values(rows)
    .onConflictDoUpdate({
      target: t.url,
      set: {
        title: sql`excluded.title`,
        sku: sql`excluded.sku`,
        imageUrl: sql`excluded.image_url`,
        search: sql`excluded.search`,
        priceNormal: sql`excluded.price_normal`,
        priceOffer: sql`excluded.price_offer`,
        inStock: sql`excluded.in_stock`,
        checkedAt: sql`now()`,
      },
    });
}

/** Cómo terminó la última lectura (`null`: bien), para mostrarlo en Estado. */
export async function markCatalog(db: Database, storeId: string, error: string | null): Promise<void> {
  const now = new Date();
  await db
    .update(schema.stores)
    .set(error ? { status: "degraded", lastErrorAt: now, lastError: error.slice(0, 200) } : { status: "ok", lastSuccessAt: now, lastError: null })
    .where(eq(schema.stores.id, storeId));
}

/**
 * Productos del catálogo que nombran casi todo lo buscado, vistos en los últimos 2 días (lo que ya no aparece en la tienda
 * deja de mostrarse). El detalle de qué calza y qué no lo decide `groupResults`, igual que con las demás tiendas.
 */
export async function searchStoreCatalog(db: Database, storeId: string, q: ParsedQuery): Promise<SearchResult[]> {
  // Las palabras son solo a-z, 0-9 y "_" (ver tokenize); "_" es comodín en LIKE y no molesta.
  const words = [...new Set(q.tokens)].slice(0, 12);
  if (!words.length) return [];
  const hits = sql<number>`(${sql.join(words.map((w) => sql`(${t.search} like ${`% ${w}%`})::int`), sql` + `)})`;
  // Primero lo que dice ser para quien se busca: si no, los 60 cupos se llenan con lo de otros.
  const audience = q.gender === "nino" ? ["nino", "joven"] : q.gender ? [q.gender, "unisex"] : [];
  const fits = audience.length ? [desc(sql`(${sql.join(audience.map((w) => sql`${t.search} like ${`% ${w} %`}`), sql` or `)})`)] : [];
  const rows = await db
    .select({ url: t.url, title: t.title, sku: t.sku, imageUrl: t.imageUrl, priceNormal: t.priceNormal, priceOffer: t.priceOffer, inStock: t.inStock, checkedAt: t.checkedAt })
    .from(t)
    .where(and(eq(t.storeId, storeId), gte(t.checkedAt, sql`now() - interval '2 days'`), sql`${hits} >= ${Math.ceil(words.length * 0.6)}`))
    .orderBy(desc(hits), ...fits, t.url)
    .limit(60);
  return rows.map((r) => ({
    storeId,
    url: r.url,
    title: r.title,
    sku: r.sku ?? undefined,
    imageUrl: r.imageUrl ?? undefined,
    priceNormal: r.priceNormal,
    priceOffer: r.priceOffer ?? undefined,
    stockStatus: r.inStock ? ("in_stock" as const) : ("out_of_stock" as const),
    checkedAt: r.checkedAt,
  }));
}
