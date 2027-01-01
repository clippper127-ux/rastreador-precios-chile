import {
  adapters,
  CATALOG_STORES,
  type CatalogStore,
  dealCategories,
  falabellaSearch,
  inCategory,
  isAllowed,
  medicineWords,
  OPEN_SHOPS,
  PHARMACIES,
  type MedicineOffer,
  parseQuery,
  parseRobots,
  solotodoSearch,
  type ParsedQuery,
  type RobotsRules,
  type SearchResult,
  type SearchSource,
  type AdapterContext,
  isSiteStore,
  siteSearch,
  sodimacSearch,
} from "@rastreador/core";
import type { Database } from "./client";
import { takeRateLimit } from "./rate-limit";
import * as schema from "./schema";
import { safeFetch } from "./sites";
import { searchStoreCatalog } from "./store-catalog";

/*
 * Búsqueda en servidor (funciona desde el celular, sin extensión): tiendas con búsqueda permitida por robots.txt
 * (Hites, La Polar, Falabella, tiendas Shopify y WooCommerce...). Una request por tienda y consulta, caché de 30 min,
 * máximo 6 búsquedas/min por tienda entre todos los usuarios. SoloTodo y Google Shopping suman el resto.
 */

const UA = process.env.WORKER_USER_AGENT || "RastreadorPreciosPersonal/0.1 (uso personal; seguimiento de precios)";
const CACHE_MS = 30 * 60_000;
/** Tope de tiendas agregadas por búsqueda, para que siga siendo rápida. */
const MAX_ADDED = 20;
/** Pedido a una tienda: nuestro nombre, español y 10 s como máximo. */
export const storeFetch = (u: string, init?: RequestInit) =>
  fetch(u, { ...init, headers: { "user-agent": UA, "accept-language": "es-CL,es;q=0.9", ...(init?.headers as Record<string, string>) }, signal: AbortSignal.timeout(10_000) });
const cache = new Map<string, { at: number; results: SearchResult[] }>();
const robotsCache = new Map<string, { at: number; rules: RobotsRules }>();

export function queryKey(q: ParsedQuery): string {
  return [...q.tokens].sort().join(" ");
}

async function robotsFor(origin: string, get: AdapterContext["fetch"]): Promise<RobotsRules> {
  const hit = robotsCache.get(origin);
  if (hit && Date.now() - hit.at < 6 * 3_600_000) return hit.rules;
  let rules: RobotsRules = { allow: [], disallow: [] };
  try {
    const res = await get(`${origin}/robots.txt`);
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
  /** Por qué falló ("HTTP 403", "timeout"…). */
  detail?: string;
  /** Si falló: la misma búsqueda en el sitio de la tienda, para abrirla a mano. */
  url?: string;
}

export async function searchServerStores(d: Database, q: ParsedQuery): Promise<StoreSearchOutcome[]> {
  const s = schema.stores;
  const all = await d.select({ id: s.id, name: s.name, domain: s.domain, enabled: s.enabled, searchMode: s.searchMode, template: s.searchUrlTemplate }).from(s);
  const enabled = new Set(all.filter((s) => s.enabled && s.searchMode === "server").map((s) => s.id));
  const searchable: SearchSource[] = [
    ...adapters.filter((a) => a.searchMode === "server" && a.search && enabled.has(a.id)).map(asSource),
    // Estas se buscan aunque su ficha no se pueda leer desde el servidor; se respetan si alguien las desactivó.
    ...[falabellaSearch, sodimacSearch, ...OPEN_SHOPS].filter((s) => all.find((x) => x.id === s.id)?.enabled !== false),
  ];
  // Tiendas que alguien agregó pegando un link, si su buscador se puede leer (se comprobó al agregarlas).
  const added = all
    .filter((x) => enabled.has(x.id) && isSiteStore(x.id) && !searchable.some((s) => s.id === x.id))
    .slice(0, MAX_ADDED)
    .flatMap((x) => siteSearch(x) ?? []);

  // Las tiendas de un rubro solo se consultan si lo buscado podría ser de ese rubro.
  const cats = dealCategories(q.raw);
  const topical = searchable.filter((s) => !s.topic || !cats.length || inCategory(cats, s.topic));

  // Shopify corta (429) a la cuarta búsqueda seguida entre todas sus tiendas: un solo turno por búsqueda, 3 por minuto.
  let shopify: Promise<boolean> | undefined;
  const poolTurn = () => (shopify ??= takeRateLimit(d, "search:pool:shopify", 3, 60));

  const turnOf = (a: SearchSource) => (a.pool || a.id === "vans" ? poolTurn : () => takeRateLimit(d, `search:${a.id}`, 6, 60));

  const catalogs = CATALOG_STORES.filter((c) => all.find((x) => x.id === c.id)?.enabled !== false);

  return Promise.all([
    ...catalogs.map((c) => queryCatalog(d, c, q)),
    ...topical.map((a) => querySource(d, a, q, turnOf(a))),
    // El dominio lo escribió una persona: se visita con el lector que revisa que no apunte a una red interna.
    ...added.map((a) => querySource(d, a, q, turnOf(a), safeFetch)),
  ]);
}

/** Una tienda que se lee completa cada pocas horas: se busca en lo guardado. */
async function queryCatalog(d: Database, c: CatalogStore, q: ParsedQuery): Promise<StoreSearchOutcome> {
  const base = { storeId: c.id, storeName: c.name };
  try {
    return { ...base, status: "ok", results: await searchStoreCatalog(d, c.id, q) };
  } catch (err) {
    console.warn(`Catálogo de ${c.name} falló:`, (err as Error).message.slice(0, 160));
    return { ...base, url: c.listing, status: "error", results: [] };
  }
}

/** Una consulta a una tienda: caché, turno, robots.txt y errores en un solo lugar. */
async function querySource(d: Database, a: SearchSource, q: ParsedQuery, turn: () => Promise<boolean>, get: AdapterContext["fetch"] = storeFetch): Promise<StoreSearchOutcome> {
  const base = { storeId: a.id, storeName: a.name };
  const open = { url: a.searchUrl(q.raw) };
  const key = `${a.id}|${queryKey(q)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return { ...base, status: "cached", results: hit.results };
  if (!(await turn())) return { ...base, ...open, status: "limited", results: [] };
  const url = new URL(a.searchUrl(q.raw));
  if (!isAllowed(await robotsFor(url.origin, get),url.pathname + url.search)) return { ...base, ...open, status: "blocked", results: [] };
  try {
    const ask = async (text: string) => (await a.search(text, { fetch: get })).filter((r) => r.title && !r.international);
    let results = await ask(q.raw);
    // Los buscadores chicos exigen todas las palabras: "cera loreal tecni art" no da nada donde se llama "Pasta Tecni Art".
    // Se repite una vez con el final, que es el nombre del producto (la categoría y la marca van primero).
    if (!results.length && a.retryShort && q.tokens.length >= 3 && (await turn())) results = await ask(q.raw.split(" ").slice(-2).join(" "));
    cache.set(key, { at: Date.now(), results });
    return { ...base, status: "ok", results };
  } catch (err) {
    console.warn(`Búsqueda en ${a.name} falló:`, (err as Error).message, (err as { cause?: unknown }).cause);
    return { ...base, ...open, status: "error", results: [], detail: (err as Error).message.slice(0, 80) };
  }
}

const asSource = (a: (typeof adapters)[number]): SearchSource => ({ id: a.id, name: a.name, searchUrl: a.searchUrl, search: a.search!.bind(a) });

/** Una sola tienda (lista de compras). */
export async function searchOneStore(d: Database, storeId: string, query: string, opts: { limit: number }): Promise<StoreSearchOutcome> {
  const adapter = adapters.find((a) => a.id === storeId && a.search);
  const source = adapter ? asSource(adapter) : OPEN_SHOPS.find((s) => s.id === storeId);
  if (!source) return { storeId, storeName: storeId, status: "error", results: [] };
  return querySource(d, source, parseQuery(query), () => takeRateLimit(d, `lista:${storeId}`, opts.limit, 60));
}

/**
 * SoloTodo (API pública): precios de Falabella, Paris, Ripley, Lider, PC Factory y otras que no podemos buscar
 * desde el servidor. Caché de 30 min y máximo 10 búsquedas/min entre todos los usuarios.
 */
export async function searchSoloTodo(d: Database, q: ParsedQuery): Promise<StoreSearchOutcome> {
  const base = { storeId: "solotodo", storeName: "SoloTodo" };
  const key = `solotodo|${queryKey(q)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return { ...base, status: "cached", results: hit.results };
  if (!(await takeRateLimit(d, "search:solotodo", 10, 60))) return { ...base, status: "limited", results: [] };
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

/**
 * Farmacias que dejan consultar, en paralelo. La búsqueda no se guarda en la base ni en los registros: solo queda un
 * rato en la memoria del servidor para no repetir la visita a la farmacia.
 */
export async function searchPharmacies(d: Database, query: string): Promise<{ store: string; ok: boolean; limited: boolean; detail?: string; offers: MedicineOffer[] }[]> {
  const words = medicineWords(query).join(" ");
  return Promise.all(
    PHARMACIES.map(async (p) => {
      const ask = (text: string) => querySource(d, p, parseQuery(text), () => takeRateLimit(d, `remedios:${p.id}`, 12, 60));
      let r = await ask(query);
      // "50 mg" y "50mg" no calzan en todos los buscadores: sin resultados, se busca solo por el nombre.
      if (!r.results.length && r.status !== "limited" && words && words !== query.trim().toLowerCase()) r = await ask(words);
      return { store: p.name, ok: r.status === "ok" || r.status === "cached", limited: r.status === "limited", detail: r.detail ?? r.status, offers: r.results as MedicineOffer[] };
    }),
  );
}
