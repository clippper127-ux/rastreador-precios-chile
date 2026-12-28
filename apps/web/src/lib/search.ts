import "server-only";
import {
  GOOGLE_PREFIX,
  googleShopping,
  googleStores,
  isForeignShop,
  type GoogleStoreOffer,
  eanFromQuery,
  LlmError,
  priceCheck,
  tavilyFromEnv,
  mentionWords,
  mergeStoreDays,
  officialStoreDays,
  type ResultGroup,
  parseQuery,
  type ParsedQuery,
  type SearchResult,
  type StoreDay,
  storeDays,
} from "@rastreador/core";
import { schema } from "@rastreador/db";
import { channelMentions, dayPosts, seenInChannels, type Mention, type Seen } from "@rastreador/db/seen";
import { queryKey, searchServerStores as serverStores, searchSoloTodo as soloTodo, type StoreSearchOutcome } from "@rastreador/db/store-search";
import { and, desc, eq, gte, ilike, isNotNull, or } from "drizzle-orm";
import { markAiKey, priceCheckProvider, shoppingProvider, storedSearchProviders } from "@rastreador/db/ai-keys";
import { findWebStores, type WebStoreFind } from "@rastreador/db/web-stores";
import { unstable_cache } from "next/cache";
import { cache } from "react";
import { db } from "./db";
import { takeRateLimit } from "./track";

/*
 * La búsqueda en tiendas y SoloTodo vive en @rastreador/db (store-search.ts): la comparten la web y el bot.
 * Aquí se suman Google Shopping, lo capturado con la extensión y el historial de los canales.
 */
export const searchServerStores = (q: ParsedQuery) => serverStores(db(), q);
export const searchSoloTodo = (q: ParsedQuery) => soloTodo(db(), q);
export { queryKey };

/** Una consulta a Google Shopping gasta 1 del plan gratis: se guarda 12 h (también entre servidores). */
const cachedGoogle = unstable_cache(
  async (userId: string, _key: string, raw: string): Promise<SearchResult[]> => {
    const p = await shoppingProvider(db(), userId);
    if (!p) return [];
    if (!(await takeRateLimit(db(), `google-shopping:${userId}`, 40, 86_400))) throw new Error("límite diario");
    try {
      const results = await googleShopping(p, raw);
      await markAiKey(db(), p.keyId, null);
      return results;
    } catch (err) {
      await markAiKey(db(), p.keyId, err instanceof LlmError && err.status === 429 ? "Se acabaron las búsquedas gratis de este mes." : (err as Error).message);
      throw err;
    }
  },
  ["google-shopping-v3"],
  { revalidate: 12 * 3_600 },
);

/** Links directos de las tiendas que venden un resultado de Google. Gasta 1 búsqueda; se guarda 12 h. */
const cachedGoogleStores = unstable_cache(
  async (userId: string, token: string): Promise<GoogleStoreOffer[]> => {
    const p = await shoppingProvider(db(), userId);
    if (!p) return [];
    if (!(await takeRateLimit(db(), `google-shopping:${userId}`, 40, 86_400))) throw new Error("límite diario");
    return googleStores(p, token);
  },
  ["google-stores-v1"],
  { revalidate: 12 * 3_600 },
);

export async function googleStoresFor(userId: string, rawQuery: string, productUrl: string): Promise<GoogleStoreOffer[]> {
  const q = parseQuery(rawQuery);
  // La búsqueda ya está guardada: de ahí sale la ficha del producto elegido (el navegador solo manda cuál es).
  const token = (await cachedGoogle(userId, queryKey(q), q.raw)).find((r) => r.url === productUrl)?.googleToken;
  return token ? cachedGoogleStores(userId, token) : [];
}

/** Falló la base de datos, antes de preguntar afuera: se puede repetir sin gastar doble. */
const DB_FAILED = /Failed query|CONNECTION_|base de datos/i;

/** Google Shopping con la clave de la persona (Ajustes → IA). `undefined`: no la ha puesto. */
export async function searchGoogle(userId: string, q: ParsedQuery, retry = true): Promise<StoreSearchOutcome | undefined> {
  const base = { storeId: "google", storeName: "Google Shopping" };
  try {
    const p = await shoppingProvider(db(), userId);
    if (!p) return undefined;
    // La ficha (googleToken) se queda en el servidor: es larga y el navegador no la necesita.
    // Las búsquedas guardadas antes de este filtro aún pueden traer tiendas de otro país.
    const results = (await cachedGoogle(userId, queryKey(q), q.raw)).filter((r) => !isForeignShop(r.storeId.slice(GOOGLE_PREFIX.length))).map((r) => ({ ...r, googleToken: undefined }));
    return { ...base, status: "ok", results };
  } catch (err) {
    const m = (err as Error).message;
    console.warn("Google Shopping falló:", m.slice(0, 160));
    if (retry && DB_FAILED.test(m)) return searchGoogle(userId, q, false);
    return { ...base, status: "error", results: [] };
  }
}

/** Tiendas chilenas que la app no conoce, por el buscador de internet (Tavily). 2 créditos por búsqueda nueva; se guarda un día. */
const cachedWebStores = unstable_cache(
  async (_key: string, raw: string, known: string[]): Promise<WebStoreFind> => {
    const engine = tavilyFromEnv() ?? (await storedSearchProviders(db()))[0];
    if (!engine) return NO_WEB;
    // El plan gratis trae 1.000 créditos al mes, compartidos con el buscador de cupones.
    if (!(await takeRateLimit(db(), "web-stores", 12, 86_400))) throw new Error("límite diario");
    return findWebStores(engine, parseQuery(raw), known);
  },
  ["tiendas-web-v3"],
  { revalidate: 24 * 3_600 },
);
const NO_WEB: WebStoreFind = { results: [], names: {}, links: [] };

export async function searchWebStores(q: ParsedQuery, known: string[]): Promise<WebStoreFind> {
  if (q.tokens.length < 2 || eanFromQuery(q)) return NO_WEB;
  try {
    return await cachedWebStores(queryKey(q), q.raw, known);
  } catch (err) {
    console.warn("Tiendas de internet:", (err as Error).message.slice(0, 160));
    return NO_WEB;
  }
}

/** Si Apify falla, no se le pregunta por 10 minutos: cada intento espera 20 s y gasta el cupo del día. Vale por servidor. */
const RETAIL_PAUSE = 10 * 60_000;
let retailPausedUntil = 0;

/** Tiendas grandes con su historial. Gasta saldo gratis de Apify (hasta US$0,08): se guarda un día. */
const cachedPriceCheck = unstable_cache(
  async (userId: string, _key: string, raw: string, today: string): Promise<SearchResult[]> => {
    const p = await priceCheckProvider(db(), userId);
    if (!p) throw new Error("sin clave");
    if (Date.now() < retailPausedUntil) throw new Error("en pausa: falló hace poco");
    if (!(await takeRateLimit(db(), `price-check:${userId}`, 20, 86_400))) throw new Error("límite diario");
    try {
      const items = await priceCheck(p, parseQuery(raw), today);
      await markAiKey(db(), p.keyId, null);
      return items;
    } catch (err) {
      if ((err as Error).message !== "sin saldo") retailPausedUntil = Date.now() + RETAIL_PAUSE;
      await markAiKey(db(), p.keyId, (err as Error).message === "sin saldo" ? "Se acabó el saldo gratis de este mes." : (err as Error).message);
      throw err;
    }
  },
  ["tiendas-apify-v1"],
  { revalidate: 24 * 3_600 },
);

export type RetailAnswer = { results: SearchResult[]; status: "ok" | "sin clave" | "sin saldo" | "límite diario" | "error" };

/** Falabella, Ripley, Paris, Lider, Hites, ABC y Jumbo, sin la extensión. Nunca lanza: si falla, se busca sin ellas. */
export async function searchRetail(userId: string, q: ParsedQuery, retry = true): Promise<RetailAnswer> {
  try {
    const results = await cachedPriceCheck(userId, queryKey(q), q.raw, new Date().toLocaleDateString("en-CA", { timeZone: "America/Santiago" }));
    return { results, status: "ok" };
  } catch (err) {
    const m = (err as Error).message;
    if (m === "sin clave" || m === "sin saldo" || m === "límite diario") return { results: [], status: m };
    console.warn("Tiendas grandes (Apify):", m.slice(0, 160));
    if (retry && DB_FAILED.test(m)) return searchRetail(userId, q, false);
    return { results: [], status: "error" };
  }
}

/** Lo que publicaron los canales y grupos de la persona sobre esta búsqueda (se guarda 15 min para no gastar tráfico). */
const cachedMentions = unstable_cache((channels: string[], words: string[]) => channelMentions(db(), channels, words), ["menciones-canales-v1"], { revalidate: 900 });

/** Canales y grupos activos de la persona (una sola consulta por página). */
const channelsOf = cache(async (userId: string): Promise<string[]> => {
  const s = schema.dealSubscriptions;
  const subs = await db().select({ id: s.channelId }).from(s).where(and(eq(s.userId, userId), eq(s.enabled, true)));
  return subs.map((x) => x.id).sort();
});

export async function mentionsFor(userId: string, q: ParsedQuery): Promise<Mention[]> {
  const rows = await cachedMentions(await channelsOf(userId), mentionWords(q));
  // La caché guarda texto: las fechas vuelven como string.
  return rows.map((m) => ({ ...m, postedAt: new Date(m.postedAt) }));
}

/** Los descuentos por día cambian poco: se guardan 3 h para no gastar tráfico de la base. */
const cachedDayPosts = unstable_cache((channels: string[]) => dayPosts(db(), channels), ["descuentos-dia-v1"], { revalidate: 3 * 3_600 });

/** Tiendas con descuento según el día: los de páginas oficiales más los publicados en los canales de la persona. Si Telegram falla, quedan los oficiales. */
export async function storeDaysFor(userId?: string): Promise<StoreDay[]> {
  let posted: StoreDay[] = [];
  try {
    const posts = userId ? await cachedDayPosts(await channelsOf(userId)) : [];
    // La caché guarda texto: las fechas vuelven como string.
    posted = storeDays(posts.map((p) => ({ ...p, postedAt: new Date(p.postedAt) })));
  } catch (err) {
    console.warn("Descuentos por día:", (err as Error).message.slice(0, 160));
  }
  return mergeStoreDays(officialStoreDays(), posted);
}

/** Historial de cada producto encontrado. Es un extra: si falla, la búsqueda sigue igual. */
export async function seenFor(mentions: Promise<Mention[]>, groups: ResultGroup[]): Promise<Record<string, Seen>> {
  try {
    return await seenInChannels(db(), await mentions, groups.map((g) => ({ key: g.key, brand: g.brand, titles: [...new Set([g.title, ...g.items.map((i) => i.title)])] })));
  } catch (err) {
    console.warn("Historial de canales:", (err as Error).message.slice(0, 160));
    return {};
  }
}

/** Resultados que la extensión capturó para esta consulta en las últimas 2 horas (los más recientes por tienda). */
export async function capturedResults(userId: string, q: ParsedQuery): Promise<{ storeId: string; results: SearchResult[] }[]> {
  const rows = await db()
    .select()
    .from(schema.searchCaptures)
    .where(
      and(
        eq(schema.searchCaptures.userId, userId),
        eq(schema.searchCaptures.queryKey, queryKey(q)),
        gte(schema.searchCaptures.createdAt, new Date(Date.now() - 2 * 3_600_000)),
      ),
    )
    .orderBy(desc(schema.searchCaptures.createdAt));
  const latest = new Map<string, SearchResult[]>();
  for (const r of rows) if (!latest.has(r.storeId)) latest.set(r.storeId, r.results as SearchResult[]);
  return [...latest].map(([storeId, results]) => ({ storeId, results }));
}

export { parseQuery };

// ─── Precios ya conocidos (fichas que alguien sigue) ─────────────────────────

/**
 * Fichas que ya seguimos (de cualquier tienda, también las que no se pueden buscar: Belsport, Zapatos.cl...)
 * que calzan con la búsqueda por nombre o por código de modelo. Van con su último precio y cuándo se revisó.
 */
export async function knownListings(q: ParsedQuery, codes: string[]): Promise<SearchResult[]> {
  const words = [...q.tokens].sort((a, b) => b.length - a.length).slice(0, 3).filter((t) => t.length >= 3);
  const byName = words.length ? and(...words.map((w) => ilike(schema.listings.title, `%${w.replace(/[%_\\]/g, "")}%`))) : undefined;
  const byCode = codes.slice(0, 10).map((c) => ilike(schema.listings.url, `%${c.replace(/[%_\\]/g, "")}%`));
  const match = or(...[byName, ...byCode].filter((x) => x != null));
  if (!match) return [];
  const rows = await db()
    .select({ listing: schema.listings, product: schema.products })
    .from(schema.listings)
    .innerJoin(schema.products, eq(schema.products.id, schema.listings.productId))
    .where(
      and(
        eq(schema.listings.status, "active"),
        or(isNotNull(schema.listings.priceNormal), isNotNull(schema.listings.priceOffer), isNotNull(schema.listings.priceCard)),
        gte(schema.listings.lastCheckedAt, new Date(Date.now() - 14 * 86_400_000)),
        match,
      ),
    )
    .limit(40);
  return rows.map(({ listing: l, product: p }) => ({
    storeId: l.storeId,
    url: l.url,
    title: l.title,
    brand: p.brand ?? undefined,
    sku: l.externalId ?? undefined,
    ean: l.ean ?? undefined,
    imageUrl: l.imageUrl ?? p.imageUrl ?? undefined,
    priceNormal: l.priceNormal ?? undefined,
    priceOffer: l.priceOffer ?? undefined,
    priceCard: l.priceCard ?? undefined,
    cardName: l.cardName ?? undefined,
    stockStatus: l.stockStatus,
    seller: l.seller ?? undefined,
    sellerType: l.sellerType ?? undefined,
    checkedAt: l.lastCheckedAt ?? undefined,
  }));
}

// ─── Búsqueda por código de barras (EAN) ─────────────────────────────────────

/** Publicaciones que ya conocemos con ese EAN (alguien las sigue), con su precio actual. */
export async function listingsByEan(ean: string): Promise<SearchResult[]> {
  const rows = await db()
    .select({ listing: schema.listings, product: schema.products })
    .from(schema.listings)
    .innerJoin(schema.products, eq(schema.products.id, schema.listings.productId))
    .where(or(eq(schema.listings.ean, ean), eq(schema.products.ean, ean)))
    .limit(20);
  return rows.map(({ listing: l, product: p }) => ({
    storeId: l.storeId,
    url: l.url,
    title: l.title,
    brand: p.brand ?? undefined,
    ean,
    imageUrl: l.imageUrl ?? p.imageUrl ?? undefined,
    priceNormal: l.priceNormal ?? undefined,
    priceOffer: l.priceOffer ?? undefined,
    priceCard: l.priceCard ?? undefined,
    cardName: l.cardName ?? undefined,
    stockStatus: l.stockStatus,
    seller: l.seller ?? undefined,
    sellerType: l.sellerType ?? undefined,
  }));
}

/**
 * Nombre del producto según Open Food Facts (base abierta y gratuita; fuerte en supermercado).
 * User-Agent genérico, sin datos personales. Devuelve "marca nombre cantidad" o undefined.
 */
export async function nameFromOpenFoodFacts(ean: string): Promise<string | undefined> {
  try {
    const res = await fetch(`https://world.openfoodfacts.org/api/v2/product/${ean}.json?fields=product_name,brands,quantity`, {
      headers: { "user-agent": "RastreadorPreciosPersonal/0.1 (uso personal)" },
      signal: AbortSignal.timeout(6_000),
      next: { revalidate: 86_400 },
    });
    if (!res.ok) return undefined;
    const data = (await res.json()) as { status?: number; product?: { product_name?: string; brands?: string; quantity?: string } };
    const p = data.product;
    if (data.status !== 1 || !p?.product_name) return undefined;
    const brand = p.brands?.split(",")[0]?.trim();
    // Sin la cantidad: cada tienda la escribe distinto ("400 g e", "400gr") y en la búsqueda contaría como modelo obligatorio.
    return [brand && !p.product_name.toLowerCase().includes(brand.toLowerCase()) ? brand : "", p.product_name]
      .join(" ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 100);
  } catch {
    return undefined;
  }
}
