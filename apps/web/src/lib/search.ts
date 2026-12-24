import "server-only";
import {
  adapters,
  falabellaSearch,
  googleShopping,
  googleStores,
  type GoogleStoreOffer,
  OPEN_SHOPS,
  LlmError,
  mentionWords,
  type ResultGroup,
  solotodoSearch,
  isAllowed,
  parseQuery,
  parseRobots,
  type ParsedQuery,
  type RobotsRules,
  type SearchResult,
  type SearchSource,
} from "@rastreador/core";
import { schema } from "@rastreador/db";
import { channelMentions, seenInChannels, type Mention, type Seen } from "@rastreador/db/seen";
import { and, desc, eq, gte, ilike, isNotNull, or } from "drizzle-orm";
import { markAiKey, shoppingProvider } from "@rastreador/db/ai-keys";
import { unstable_cache } from "next/cache";
import { db } from "./db";
import { takeRateLimit } from "./track";

/*
 * Búsqueda en servidor (funciona desde el celular, sin extensión): tiendas con búsqueda permitida por robots.txt
 * (Hites, La Polar, Falabella, tiendas Shopify y WooCommerce...). Una request por tienda y consulta, caché de 30 min,
 * máximo 6 búsquedas/min por tienda entre todos los usuarios. SoloTodo y Google Shopping suman el resto.
 */

const UA = process.env.WORKER_USER_AGENT ?? "RastreadorPreciosPersonal/0.1 (uso personal; seguimiento de precios)";
const CACHE_MS = 30 * 60_000;
const cache = new Map<string, { at: number; results: SearchResult[] }>();
const robotsCache = new Map<string, { at: number; rules: RobotsRules }>();

export function queryKey(q: ParsedQuery): string {
  return [...q.tokens].sort().join(" ");
}

async function robotsFor(origin: string): Promise<RobotsRules> {
  const hit = robotsCache.get(origin);
  if (hit && Date.now() - hit.at < 6 * 3_600_000) return hit.rules;
  let rules: RobotsRules = { allow: [], disallow: [] };
  try {
    const res = await fetch(`${origin}/robots.txt`, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(6_000) });
    if (res.ok) rules = parseRobots(await res.text(), UA);
  } catch {
    /* sin robots: se asume permitido */
  }
  robotsCache.set(origin, { at: Date.now(), rules });
  return rules;
}

export interface StoreSearchOutcome {
  storeId: string;
  storeName: string;
  status: "ok" | "cached" | "limited" | "blocked" | "error";
  results: SearchResult[];
}

export async function searchServerStores(q: ParsedQuery): Promise<StoreSearchOutcome[]> {
  const d = db();
  const all = await d.select({ id: schema.stores.id, enabled: schema.stores.enabled, searchMode: schema.stores.searchMode }).from(schema.stores);
  const enabled = new Set(all.filter((s) => s.enabled && s.searchMode === "server").map((s) => s.id));
  const searchable: SearchSource[] = [
    ...adapters.filter((a) => a.searchMode === "server" && a.search && enabled.has(a.id)).map((a) => ({ id: a.id, name: a.name, searchUrl: a.searchUrl, search: a.search!.bind(a) })),
    // Estas se buscan aunque su ficha no se pueda leer desde el servidor; se respetan si alguien las desactivó.
    ...[falabellaSearch, ...OPEN_SHOPS].filter((s) => all.find((x) => x.id === s.id)?.enabled !== false),
  ];

  // Shopify corta (429) a la cuarta búsqueda seguida entre todas sus tiendas: un solo turno por búsqueda, 3 por minuto.
  let shopify: Promise<boolean> | undefined;
  const poolTurn = () => (shopify ??= takeRateLimit(d, "search:pool:shopify", 3, 60));

  return Promise.all(
    searchable.map(async (a): Promise<StoreSearchOutcome> => {
      const base = { storeId: a.id, storeName: a.name };
      const key = `${a.id}|${queryKey(q)}`;
      const hit = cache.get(key);
      if (hit && Date.now() - hit.at < CACHE_MS) return { ...base, status: "cached", results: hit.results };
      if (a.pool || a.id === "vans" ? !(await poolTurn()) : !(await takeRateLimit(d, `search:${a.id}`, 6, 60))) return { ...base, status: "limited", results: [] };

      const url = new URL(a.searchUrl(q.raw));
      if (!isAllowed(await robotsFor(url.origin), url.pathname + url.search)) return { ...base, status: "blocked", results: [] };
      try {
        const results = await a.search(q.raw, {
          fetch: (u, init) =>
            fetch(u, {
              ...init,
              headers: { "user-agent": UA, "accept-language": "es-CL,es;q=0.9", ...init?.headers },
              signal: AbortSignal.timeout(10_000),
            }),
        });
        const withData = results.filter((r) => r.title);
        cache.set(key, { at: Date.now(), results: withData });
        return { ...base, status: "ok", results: withData };
      } catch (err) {
        console.warn(`Búsqueda en ${a.name} falló:`, (err as Error).message, (err as { cause?: unknown }).cause);
        return { ...base, status: "error", results: [] };
      }
    }),
  );
}

/**
 * SoloTodo (API pública): precios de Falabella, Paris, Ripley, Lider, PC Factory y otras que no podemos buscar
 * desde el servidor. Caché de 30 min y máximo 10 búsquedas/min entre todos los usuarios.
 */
export async function searchSoloTodo(q: ParsedQuery): Promise<StoreSearchOutcome> {
  const base = { storeId: "solotodo", storeName: "SoloTodo" };
  const key = `solotodo|${queryKey(q)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return { ...base, status: "cached", results: hit.results };
  if (!(await takeRateLimit(db(), "search:solotodo", 10, 60))) return { ...base, status: "limited", results: [] };
  try {
    const results = await solotodoSearch(q.raw, {
      fetch: (u, init) =>
        fetch(u, { ...init, headers: { "user-agent": UA, ...(init?.headers as Record<string, string>) }, signal: AbortSignal.timeout(10_000) }),
    });
    cache.set(key, { at: Date.now(), results });
    return { ...base, status: "ok", results };
  } catch (err) {
    console.warn("Búsqueda en SoloTodo falló:", (err as Error).message);
    return { ...base, status: "error", results: [] };
  }
}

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

/** Google Shopping con la clave de la persona (Ajustes → IA). `undefined`: no la ha puesto. */
export async function searchGoogle(userId: string, q: ParsedQuery): Promise<StoreSearchOutcome | undefined> {
  const base = { storeId: "google", storeName: "Google Shopping" };
  try {
    const p = await shoppingProvider(db(), userId);
    if (!p) return undefined;
    // La ficha (googleToken) se queda en el servidor: es larga y el navegador no la necesita.
    const results = (await cachedGoogle(userId, queryKey(q), q.raw)).map((r) => ({ ...r, googleToken: undefined }));
    return { ...base, status: "ok", results };
  } catch (err) {
    console.warn("Google Shopping falló:", (err as Error).message);
    return { ...base, status: "error", results: [] };
  }
}

/** Lo que publicaron los canales y grupos de la persona sobre esta búsqueda (se guarda 15 min para no gastar tráfico). */
const cachedMentions = unstable_cache((channels: string[], words: string[]) => channelMentions(db(), channels, words), ["menciones-canales-v1"], { revalidate: 900 });

export async function mentionsFor(userId: string, q: ParsedQuery): Promise<Mention[]> {
  const s = schema.dealSubscriptions;
  const subs = await db().select({ id: s.channelId }).from(s).where(and(eq(s.userId, userId), eq(s.enabled, true)));
  const rows = await cachedMentions(subs.map((x) => x.id).sort(), mentionWords(q));
  // La caché guarda texto: las fechas vuelven como string.
  return rows.map((m) => ({ ...m, postedAt: new Date(m.postedAt) }));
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
