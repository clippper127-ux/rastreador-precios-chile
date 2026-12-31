import { createShopifyAdapter } from "./adapters/shopify";
import { siteStoreId } from "./adapters/generic";
import { AdapterError, looksBlocked, type AdapterContext } from "./adapter";
import { EXTENSION_STORES, falabellaFromNextData, falabellaFromSearchItem, isInternationalItem } from "./capture";
import { failure, type LlmProvider } from "./llm";
import { toCLP } from "./price";
import type { DealCategory } from "./radar/categories";
import { sameProduct, tokenize, variantConflict } from "./search";
import type { SearchResult } from "./types";
import { normalizeListingUrl } from "./url";

/*
 * Fuentes del buscador que funcionan SIN la extensión (desde el celular): solo buscan, no siguen precios.
 * Todas fueron probadas con nuestro lector honesto y su robots.txt permite la búsqueda (2026-12-22).
 */

export interface SearchSource {
  id: string;
  name: string;
  searchUrl(query: string): string;
  search(query: string, ctx: AdapterContext): Promise<SearchResult[]>;
  /** Fuentes que comparten un mismo límite por minuto (Shopify cuenta todas sus tiendas juntas). */
  pool?: string;
  /** Rubro único de la tienda: no se le pregunta por otras cosas. */
  topic?: DealCategory;
  /** Sin resultados, repetir con las dos últimas palabras. */
  retryShort?: boolean;
}

async function textOf(res: Response, id: string): Promise<string> {
  const body = await res.text();
  if (looksBlocked(res.status)) throw new AdapterError("blocked", `HTTP ${res.status}`, id, res.status);
  if (!res.ok) throw new AdapterError("network", `HTTP ${res.status}`, id, res.status);
  return body;
}

/** Resultados de la búsqueda de Falabella o Sodimac (JSON __NEXT_DATA__ de la página). Incluye vendedores del marketplace. */
export function parseFalabellaSearch(html: string, storeId: "falabella" | "sodimac" = "falabella"): SearchResult[] {
  const store = EXTENSION_STORES.find((s) => s.id === storeId)!;
  const raw = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)?.[1];
  if (!raw) return [];
  let data: { props?: { pageProps?: { results?: unknown; productData?: { id?: string; slug?: string; isOutOfStock?: boolean; internationalShipping?: { applicable?: boolean } } } } };
  try {
    data = JSON.parse(raw) as typeof data;
  } catch {
    return [];
  }
  const results = data.props?.pageProps?.results;
  // Si la búsqueda calza con un solo producto, Falabella salta directo a su ficha (que además sí dice si hay stock).
  const pd = data.props?.pageProps?.productData;
  if (!results && storeId === "falabella" && pd?.id && /^\d+$/.test(pd.id)) {
    const url = `https://www.falabella.com/falabella-cl/product/${pd.id}${pd.slug && /^[\w-]+$/.test(pd.slug) ? `/${pd.slug}` : ""}`;
    const c = falabellaFromNextData(data, url, store);
    if (!c || (c.priceNormal == null && c.priceOffer == null && c.priceCard == null)) return [];
    return [{ ...c, ...(pd.isOutOfStock === true && { stockStatus: "out_of_stock" as const }), url: normalizeListingUrl(url), storeId, ...(pd.internationalShipping?.applicable === true && { international: true }) }];
  }
  if (!Array.isArray(results)) return [];
  const out: SearchResult[] = [];
  for (const r of results as Parameters<typeof falabellaFromSearchItem>[0][]) {
    if (!r?.url || !r.displayName || !URL.canParse(r.url)) continue;
    const c = falabellaFromSearchItem(r, store);
    if (c.priceNormal == null && c.priceOffer == null && c.priceCard == null) continue;
    out.push({ ...c, url: normalizeListingUrl(c.url.split("?")[0]!), storeId, ...(isInternationalItem(r) && { international: true }) });
  }
  return out;
}

const falabellaUrl = (q: string) => `https://www.falabella.com/falabella-cl/search?Ntt=${encodeURIComponent(q)}`;
export const falabellaSearch: SearchSource = {
  id: "falabella",
  name: "Falabella",
  searchUrl: falabellaUrl,
  search: async (q, ctx) => parseFalabellaSearch(await textOf(await ctx.fetch(falabellaUrl(q)), "falabella")),
};

/**
 * Sodimac usa la misma plataforma y deja buscar desde el servidor (robots.txt permite /search; probado el 2026-12-26).
 * Solo sirve cuando la búsqueda lleva a una categoría ("taladro"). En las demás responde con `searchProps`, que trae
 * códigos antiguos cuyo link no abre la ficha: esas no se leen a propósito y las busca la extensión.
 */
const sodimacUrl = (q: string) => `https://www.sodimac.cl/sodimac-cl/search?Ntt=${encodeURIComponent(q)}`;
export const sodimacSearch: SearchSource = {
  id: "sodimac",
  name: "Sodimac",
  searchUrl: sodimacUrl,
  search: async (q, ctx) => parseFalabellaSearch(await textOf(await ctx.fetch(sodimacUrl(q)), "sodimac"), "sodimac"),
};

interface WooProduct {
  name?: string;
  permalink?: string;
  sku?: string;
  is_in_stock?: boolean;
  images?: { src?: string }[];
  prices?: { price?: string; regular_price?: string; currency_code?: string; currency_minor_unit?: number };
}

const plain = (s: string) =>
  s
    .replace(/<[^>]+>/g, " ")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();

/** API pública de tienda de WooCommerce (Store API). */
export function parseWooSearch(json: string, storeId: string): SearchResult[] {
  let list: unknown;
  try {
    list = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  const out: SearchResult[] = [];
  for (const p of list as WooProduct[]) {
    if (!p.name || !p.permalink?.startsWith("https://") || (p.prices?.currency_code ?? "CLP") !== "CLP") continue;
    const div = 10 ** (p.prices?.currency_minor_unit ?? 0);
    const price = Math.round(Number(p.prices?.price) / div);
    const regular = Math.round(Number(p.prices?.regular_price) / div);
    if (!(price > 0)) continue;
    out.push({
      storeId,
      url: p.permalink,
      title: plain(p.name),
      sku: p.sku || undefined,
      imageUrl: p.images?.[0]?.src,
      priceNormal: regular > price ? regular : price,
      priceOffer: regular > price ? price : undefined,
      stockStatus: p.is_in_stock === false ? "out_of_stock" : "in_stock",
      sellerType: "store",
    });
  }
  return out;
}

const shopify = (domain: string, name: string): SearchSource => {
  const a = createShopifyAdapter({ id: siteStoreId(domain), name, domain });
  const url = (q: string) => `https://www.${domain}/search/suggest.json?q=${encodeURIComponent(q)}&resources[type]=product&resources[limit]=10`;
  return { id: a.id, name, searchUrl: url, search: (q, ctx) => a.search!(q, ctx), pool: "shopify" };
};
const woo = (domain: string, name: string): SearchSource => {
  const id = siteStoreId(domain);
  const url = (q: string) => `https://www.${domain}/wp-json/wc/store/v1/products?search=${encodeURIComponent(q)}&per_page=10`;
  return { id, name, searchUrl: url, search: async (q, ctx) => parseWooSearch(await textOf(await ctx.fetch(url(q)), id), id) };
};

/** Acuenta: los productos vienen como datos de Next.js (texto JSON dentro de otro texto) en la página de búsqueda. */
export function parseAcuentaSearch(html: string, storeId: string): SearchResult[] {
  let data = "";
  for (const m of html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)) {
    try {
      data += JSON.parse(m[1]!) as string;
    } catch {
      /* trozo cortado: se ignora */
    }
  }
  const out: SearchResult[] = [];
  const text = (s: string) => JSON.parse(`"${s}"`) as string;
  for (const m of data.matchAll(/\{"name":"((?:[^"\\]|\\.)+)","price":(\d+),"photosUrl"/g)) {
    // Los campos siguientes son de este producto hasta que empieza otro.
    const next = data.indexOf('{"name":"', m.index + 10);
    const rest = data.slice(m.index, next > 0 ? next : m.index + 6_000);
    const slug = rest.match(/"slug":"([^"]+)"/)?.[1];
    const price = toCLP(Number(m[2]));
    if (!slug || !price) continue;
    const url = `https://www.acuenta.cl/p/${slug}`;
    if (out.some((x) => x.url === url)) continue;
    const brand = rest.match(/"brand":"((?:[^"\\]|\\.)*)"/)?.[1];
    out.push({ storeId, url, title: text(m[1]!), brand: brand ? text(brand) : undefined, priceNormal: price, stockStatus: /"isAvailable":false/.test(rest) ? "out_of_stock" : "in_stock", sellerType: "store" });
  }
  return out;
}

/** Farmacias Ahumada: nombre, precio de venta y precio normal (tachado) de cada ficha del listado. */
export function parseAhumadaSearch(html: string, storeId: string): SearchResult[] {
  const out: SearchResult[] = [];
  for (const tile of html.split(/class="product product-tile-wrapper/).slice(1, 41)) {
    const link = tile.match(/class="pdp-link">[\s\S]*?href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    const block = tile.match(/<div class="price">([\s\S]{0,6000})/)?.[1] ?? "";
    const money = (s: string | undefined) => toCLP(s?.match(/\$\s?(\d{1,3}(?:\.\d{3})+|\d{3,})/)?.[1]);
    const sales = money(block.match(/class="sales[\s\S]{0,1500}/)?.[0]);
    const list = money(block.match(/class="[^"]*(?:strike-through|\blist\b)[\s\S]{0,800}/)?.[0]);
    const price = sales ?? list;
    if (!link || !price) continue;
    const url = new URL(link[1]!, "https://www.farmaciasahumada.cl").toString();
    if (out.some((x) => x.url === url)) continue;
    const old = list && list > price ? list : undefined;
    out.push({
      storeId,
      url,
      title: decodeEntities(plain(link[2]!)).trim(),
      imageUrl: tile.match(/<img class="tile-image"\s+src="(https:[^"]+)"/)?.[1]?.replace(/&amp;/g, "&"),
      priceNormal: old ?? price,
      priceOffer: old ? price : undefined,
      stockStatus: "in_stock",
      sellerType: "store",
    });
  }
  return out;
}

const LETTERS: Record<string, string> = { acute: "áéíóúÁÉÍÓÚ", tilde: "ñÑ", uml: "üÜ" };
const decodeEntities = (s: string) =>
  s.replace(/&([a-zA-Z])(acute|tilde|uml);/g, (all, c: string, k: string) => [...LETTERS[k]!].find((l) => l.normalize("NFD")[0] === c) ?? all);

const page = (domain: string, name: string, path: (q: string) => string, parse: (html: string, id: string) => SearchResult[]): SearchSource => {
  const id = siteStoreId(domain);
  const url = (q: string) => `https://www.${domain}${path(encodeURIComponent(q))}`;
  return { id, name, searchUrl: url, search: async (q, ctx) => parse(await textOf(await ctx.fetch(url(q)), id), id) };
};

/** Tiendas chilenas con buscador abierto. Agregar una = una línea (antes, medirla con `search:probe`). */
export const OPEN_SHOPS: SearchSource[] = [
  shopify("bold.cl", "Bold"),
  shopify("eliteperfumes.cl", "Elite Perfumes"),
  shopify("columbiachile.cl", "Columbia"),
  shopify("hushpuppies.cl", "Hush Puppies"),
  shopify("merrell.cl", "Merrell"),
  shopify("aufbau.cl", "Aufbau"),
  shopify("mashini.cl", "Mashini"),
  shopify("crossmountain.cl", "Cross Mountain"),
  woo("clubdeperrosygatos.cl", "Club de Perros y Gatos"),
  // Belleza y peluquería (probadas el 2026-12-26). Pichara es Shopify; Sally Beauty usa la búsqueda pública de VTEX.
  { ...shopify("pichara.cl", "Pichara"), topic: "belleza" },
  { ...woo("dperfumes.cl", "Dperfumes"), topic: "belleza", retryShort: true },
  { ...woo("dileyn.cl", "Dileyn"), topic: "belleza", retryShort: true },
  page("acuenta.cl", "Acuenta", (q) => `/search?name=${q}`, parseAcuentaSearch),
  page("farmaciasahumada.cl", "Farmacias Ahumada", (q) => `/search?q=${q}`, parseAhumadaSearch),
];

/**
 * Dónde se compara la lista de compras. Lider no está a propósito: su robots.txt es ambiguo (lista /search* como
 * prohibido) y ante la duda no se usa; Tottus, Unimarc y Cugat bloquean programas.
 */
export const GROCERY_STORES = ["jumbo", "santaisabel", siteStoreId("acuenta.cl"), siteStoreId("farmaciasahumada.cl")];

// ─── Google Shopping (vía SerpApi, con la clave de la persona) ───────────────

/** Los resultados de Google llevan a la ficha de Google: para seguirlos se pide antes el link de la tienda (`googleStores`). */
export const GOOGLE_PREFIX = "google:";
export const isGoogleResult = (r: Pick<SearchResult, "storeId">) => r.storeId.startsWith(GOOGLE_PREFIX);

interface SerpShoppingItem {
  title?: string;
  link?: string;
  product_link?: string;
  source?: string;
  price?: string;
  old_price?: string;
  thumbnail?: string;
  second_hand_condition?: string;
  immersive_product_page_token?: string;
}

/** "$199.990", "CLP 199.990", "199.990,00" → 199990. Otra moneda → undefined. (extracted_price confunde el punto de miles.) */
export function shoppingPrice(s: string | undefined): number | undefined {
  if (!s || /us\$|usd|€|eur/i.test(s)) return undefined;
  const n = toCLP(s.replace(/,\d{1,2}(?!\d)/, ""));
  return n != null && n >= 100 ? n : undefined;
}

/** Tiendas que envían desde otro país (se comparan sin espacios ni signos: "EBay - vendedor", "Care to Beauty"). */
const FOREIGN =
  /^(ubuy|desertcart|fruugo|whizz|microless|ebay|aliexpress|alibaba|amazon|temu|shein|etsy|iherb|walmart|bestbuy|newegg|dhgate|banggood|joom|wish|gosupps|sweetcare|caretobeauty|yesstyle|stylevana|stylekorean|farfetch|asos|zalando|ssense|mytheresa|cettire|stockx|goatcom|lookfantastic|cultbeauty|strawberrynet|fragrancex|deporvillage|misterworker|tradeinn|buydirectsave)|^(runner|dress|tech|trekk|bike|swimm?|dive|smash|goal|motard|kid|wave|xtreme|snow|out|volley|hand)inn$/;

/** Tiendas de otro país e importadoras a precio inflado: por decisión de la persona no se muestra nada internacional. */
export function isForeignShop(source: string): boolean {
  return FOREIGN.test(source.toLowerCase().replace(/[^a-z0-9]/g, "").replace(/com$/, "")) || /\.(?!cl\b)[a-z]{2}$/i.test(source.trim()) || !/[a-z0-9]/i.test(source);
}

/** "mercadolibre.cl" y "Mercadolibre.cl" son la misma tienda. */
function shopName(source: string): string {
  const s = source.trim().replace(/\.(cl|com)$/i, "").slice(0, 60);
  if (/^mercado\s?libre$/i.test(s)) return "Mercado Libre";
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function parseGoogleShopping(data: unknown): SearchResult[] {
  const items = (data as { shopping_results?: SerpShoppingItem[] } | null)?.shopping_results;
  if (!Array.isArray(items)) return [];
  const out: SearchResult[] = [];
  const seen = new Set<string>();
  for (const it of items) {
    const price = shoppingPrice(it.price);
    const url = it.product_link ?? it.link;
    if (!it.title || !it.source || price == null || !url?.startsWith("https://") || it.second_hand_condition || isForeignShop(it.source)) continue;
    const old = shoppingPrice(it.old_price);
    // Google repite la misma ficha por color o talla, con el mismo nombre y precio: basta una.
    const same = `${shopName(it.source)}|${tokenize(it.title).sort().join(" ")}|${price}`;
    if (seen.has(same)) continue;
    seen.add(same);
    out.push({
      storeId: `${GOOGLE_PREFIX}${shopName(it.source)}`,
      url,
      title: it.title,
      imageUrl: it.thumbnail?.startsWith("https://") ? it.thumbnail : undefined,
      priceNormal: old && old > price ? old : price,
      priceOffer: old && old > price ? price : undefined,
      stockStatus: "unknown",
      googleToken: it.immersive_product_page_token,
    });
  }
  return out;
}

export interface GoogleStoreOffer {
  store: string;
  title: string;
  url: string;
  price: number;
}

/** Ficha de un producto en Google: link directo y precio en cada tienda chilena. */
export function parseGoogleStores(data: unknown): GoogleStoreOffer[] {
  const stores = (data as { product_results?: { stores?: { name?: string; link?: string; title?: string; price?: string }[] } } | null)?.product_results?.stores;
  if (!Array.isArray(stores)) return [];
  const out: GoogleStoreOffer[] = [];
  for (const s of stores) {
    // "$5,000.00" es otro formato (u otra moneda): no se adivina.
    const price = /\.\d{2}$/.test(s.price?.trim() ?? "") ? undefined : shoppingPrice(s.price);
    if (!s.name || !s.link || price == null || isForeignShop(s.name) || !URL.canParse(s.link)) continue;
    const u = new URL(s.link);
    if (u.protocol !== "https:" || !(u.hostname.endsWith(".cl") || /(^|\.)falabella\.com$/.test(u.hostname))) continue;
    for (const k of [...u.searchParams.keys()]) if (/^(srsltid|utm_|gclid|gad_)/i.test(k)) u.searchParams.delete(k);
    const url = normalizeListingUrl(u.toString());
    if (!out.some((o) => o.url === url)) out.push({ store: shopName(s.name), title: s.title ?? "", url, price });
  }
  return out.sort((a, b) => a.price - b.price);
}

async function serpapi(p: LlmProvider, query: Record<string, string>, fetchImpl: typeof fetch): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchImpl(`${p.url}?${new URLSearchParams({ ...query, gl: "cl", hl: "es", api_key: p.key ?? "" })}`, { signal: AbortSignal.timeout(20_000) });
  } catch {
    // Sin el error original: podría traer la dirección con la clave.
    throw new Error("Google Shopping (SerpApi) no respondió");
  }
  if (!res.ok) throw await failure(p, res);
  return res.json();
}

/** Tiendas que venden un resultado de Google (gasta 1 búsqueda del plan). */
export async function googleStores(p: LlmProvider, token: string, fetchImpl: typeof fetch = fetch): Promise<GoogleStoreOffer[]> {
  return parseGoogleStores(await serpapi(p, { engine: "google_immersive_product", page_token: token }, fetchImpl));
}

export async function googleShopping(p: LlmProvider, query: string, fetchImpl: typeof fetch = fetch): Promise<SearchResult[]> {
  return parseGoogleShopping(await serpapi(p, { engine: "google_shopping", q: query.slice(0, 200), google_domain: "google.cl" }, fetchImpl));
}

/** Quita de Google lo que ya vino directo de esa misma tienda (precio más fresco y se puede seguir). */
export function dropKnownFromGoogle(google: SearchResult[], live: SearchResult[], names: Record<string, string>): SearchResult[] {
  const norm = (s: string) => s.toLowerCase().replace(/\.(cl|com).*$/, "").replace(/[^a-z0-9]/g, "");
  return google.filter((g) => {
    const source = norm(g.storeId.slice(GOOGLE_PREFIX.length));
    return !live.some((r) => {
      const name = norm(names[r.storeId] ?? r.storeId);
      return !!name && source.startsWith(name) && sameProduct(r, g) && !variantConflict(r.title, g.title);
    });
  });
}
