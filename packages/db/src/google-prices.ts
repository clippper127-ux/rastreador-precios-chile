import {
  adapters,
  CATALOG_STORES,
  googleShopping,
  googleStores,
  modelTokens,
  parseListingUrl,
  sameProduct,
  tokenize,
  type CapturedProduct,
  type GoogleStoreOffer,
  type SearchResult,
} from "@rastreador/core";
import { and, eq, isNull, notInArray, sql } from "drizzle-orm";
import { markAiKey, shoppingProvider } from "./ai-keys";
import type { Database } from "./client";
import { takeRateLimit } from "./rate-limit";
import * as schema from "./schema";
import { recordCapture } from "./track";

/*
 * Precio diario, sin extensión, de lo que sigues en tiendas que no dejan leer su ficha (Paris, Lider…) y que SoloTodo
 * no tiene: la ficha de Google Shopping trae el link y el precio de cada tienda. Usa la clave de la propia persona y
 * solo toma la publicación con el MISMO código de producto: no se adivina por el nombre.
 */

/** Tiendas que ya se leen por otra vía. */
const READABLE = [...adapters.map((a) => a.id), ...CATALOG_STORES.map((s) => s.id)];
const EVERY_HOURS = 20;
/** Cada producto gasta 2 búsquedas del plan gratis (250 al mes, las mismas del buscador). */
const PER_DAY = 3;
/** Con menos que esto, lo que queda del mes es para buscar. */
const KEEP_FREE = 60;

/** Código del producto en el link: la misma ficha aparece con distintos nombres en la ruta. */
export function productCode(url: string): string | undefined {
  const path = new URL(url).pathname;
  const last = path.match(/\/product\/(?:prod)?(\d+)/)?.[1] ?? path.split("/").filter(Boolean).at(-1)?.replace(/\.html?$/i, "").split("-").at(-1);
  return last && last.length >= (/^\d+$/.test(last) ? 6 : 8) && /\d/.test(last) ? last.toUpperCase() : undefined;
}

/** La oferta de esa misma publicación, o nada. */
export function sameListing(offers: GoogleStoreOffer[], listing: { storeId: string; url: string }): GoogleStoreOffer | undefined {
  const code = productCode(listing.url);
  return offers.find((o) => {
    const p = parseListingUrl(o.url);
    return p.ok && p.storeId === listing.storeId && (p.url === listing.url || (!!code && productCode(p.url) === code));
  });
}

interface Known {
  title: string;
  priceNormal: number | null;
  priceOffer: number | null;
  priceCard: number | null;
  cardName: string | null;
}

/** Google da un solo precio, sin tarjeta. Si no cambió, se conserva lo que ya se sabía de la publicación. */
export function captureFrom(listing: Known & { url: string }, price: number): CapturedProduct | undefined {
  const now = listing.priceOffer ?? listing.priceNormal;
  // Un salto así suele ser otro formato o un dato viejo de Google: mejor no avisar una baja falsa.
  if (now && (price < now * 0.5 || price > now * 2)) return undefined;
  const base = { url: listing.url, title: listing.title, stockStatus: "unknown" as const };
  if (price === now)
    return { ...base, priceNormal: listing.priceNormal ?? undefined, priceOffer: listing.priceOffer ?? undefined, priceCard: listing.priceCard ?? undefined, cardName: listing.cardName ?? undefined };
  return listing.priceNormal && listing.priceNormal > price ? { ...base, priceNormal: listing.priceNormal, priceOffer: price } : { ...base, priceNormal: price };
}

/** Qué ficha de Google abrir: la del mismo producto; si no, una que comparta el código del modelo. */
export function pickGoogle(results: SearchResult[], title: string): SearchResult | undefined {
  const own: SearchResult = { storeId: "", url: "", title, stockStatus: "unknown" };
  const withToken = results.filter((r) => r.googleToken);
  const codes = modelTokens(tokenize(title)).filter((t) => t.length >= 4 && /[a-z]/.test(t));
  return withToken.find((r) => sameProduct(own, r)) ?? withToken.find((r) => tokenize(r.title).some((t) => codes.includes(t) && !/^\d+(ml|gb|tb|w|kg|g|cm|mm|l)$/.test(t)));
}

export interface GooglePassSummary {
  products: number;
  refreshed: number;
  changed: number;
  missing: number;
  errors: number;
}

export async function googlePricesPass(db: Database, fetchImpl: typeof fetch = fetch): Promise<GooglePassSummary> {
  const sum: GooglePassSummary = { products: 0, refreshed: 0, changed: 0, missing: 0, errors: 0 };
  const l = schema.listings;
  const w = schema.watches;
  const rows = await db
    .select({
      userId: w.userId, productId: l.productId, name: schema.products.canonicalName,
      id: l.id, storeId: l.storeId, url: l.url, title: l.title,
      priceNormal: l.priceNormal, priceOffer: l.priceOffer, priceCard: l.priceCard, cardName: l.cardName, checkedAt: l.lastCheckedAt,
    })
    .from(l)
    .innerJoin(schema.products, eq(schema.products.id, l.productId))
    .innerJoin(w, and(eq(w.productId, l.productId), eq(w.active, true)))
    .innerJoin(schema.watchListings, and(eq(schema.watchListings.watchId, w.id), eq(schema.watchListings.listingId, l.id), eq(schema.watchListings.enabled, true)))
    .innerJoin(schema.stores, and(eq(schema.stores.id, l.storeId), eq(schema.stores.enabled, true), eq(schema.stores.paused, false)))
    .where(and(eq(l.status, "active"), isNull(l.solotodoEntityId), notInArray(l.storeId, READABLE), sql`${l.storeId} not like 'web:%'`))
    .orderBy(sql`${l.lastCheckedAt} asc nulls first`)
    .limit(200);
  const old = Date.now() - EVERY_HOURS * 3_600_000;
  const groups = new Map<string, typeof rows>();
  for (const r of rows) {
    if (r.checkedAt && r.checkedAt.getTime() > old) continue;
    const key = `${r.userId}|${r.productId}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }

  const users = new Map<string, Awaited<ReturnType<typeof shoppingProvider>>>();
  const done = new Set<string>();
  for (const group of groups.values()) {
    const { userId, productId, name } = group[0]!;
    // Dos personas pueden seguir lo mismo: basta una consulta.
    if (done.has(productId)) continue;
    if (!users.has(userId)) {
      const own = await shoppingProvider(db, userId);
      users.set(userId, own && (await searchesLeft(own.key ?? "", fetchImpl)) > KEEP_FREE ? own : undefined);
    }
    const p = users.get(userId);
    // Se intenta una vez al día aunque no aparezca, para no gastar el cupo en lo que Google no tiene.
    if (!p || !(await takeRateLimit(db, `google-precio:${productId}`, 1, 86_400)) || !(await takeRateLimit(db, `google-seguidos:${userId}`, PER_DAY, 86_400))) continue;
    done.add(productId);
    sum.products++;
    try {
      const title = name.replace(/^Pendiente:\s*/, "");
      const query = title.replace(/[^\p{L}\p{N}.,-]+/gu, " ").trim().split(" ").slice(0, 6).join(" ");
      const token = pickGoogle(await googleShopping(p, query, fetchImpl), title)?.googleToken;
      const offers = token ? await googleStores(p, token, fetchImpl) : [];
      await markAiKey(db, p.keyId, null);
      for (const listing of group) {
        const offer = sameListing(offers, listing);
        const cap = offer && captureFrom(listing, offer.price);
        if (!cap) {
          sum.missing++;
          continue;
        }
        const { changed } = await recordCapture(db, listing.id, cap, "feed", null);
        sum.refreshed++;
        if (changed) sum.changed++;
      }
    } catch (err) {
      sum.errors++;
      await markAiKey(db, p.keyId, (err as Error).message.slice(0, 160)).catch(() => undefined);
      users.set(userId, undefined);
    }
  }
  return sum;
}

/** Cuántas búsquedas quedan este mes (consultarlo es gratis). Si no se sabe, no se gasta. */
async function searchesLeft(key: string, fetchImpl: typeof fetch): Promise<number> {
  try {
    const res = await fetchImpl(`https://serpapi.com/account.json?${new URLSearchParams({ api_key: key })}`, { signal: AbortSignal.timeout(15_000) });
    return res.ok ? Number(((await res.json()) as { total_searches_left?: number }).total_searches_left ?? 0) : 0;
  } catch {
    return 0;
  }
}
