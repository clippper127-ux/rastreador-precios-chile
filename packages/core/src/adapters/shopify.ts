import { AdapterError, looksBlocked, type AdapterContext, type StoreAdapter } from "../adapter";
import type { CLP, ProductSnapshot, SearchResult } from "../types";
import { hostMatches } from "../url";

/**
 * Tiendas en Shopify (p. ej. vans.cl), con la API pública de tienda de Shopify (Ajax API, documentada):
 * - Búsqueda: /search/suggest.json (búsqueda predictiva) → título, precio, "precio antes", stock, foto, etiquetas.
 * - Ficha: la misma búsqueda con el código del producto (vans.cl responde 429 a /products/x.js para lectores
 *   que no son navegador). `parseShopifyProduct` lee /products/x.js para tiendas que sí lo permiten.
 * Su robots.txt permite /products y /search; no se usa carrito ni checkout.
 */

export interface ShopifyConfig {
  id: string;
  name: string;
  /** Dominio sin "www." */
  domain: string;
  /** Origen del sitio si no es https://www.<dominio> (tiendas agregadas desde la web). */
  origin?: string;
  /** Marca a mostrar si la tienda pone otra cosa en "vendor" (p. ej. "vanscl"). */
  brand?: string;
}

interface ShopifyVariant {
  available?: boolean;
  sku?: string | null;
  barcode?: string | null;
}

interface ShopifyProductJs {
  title?: string;
  handle?: string;
  vendor?: string;
  tags?: string[];
  price?: number;
  compare_at_price?: number | null;
  available?: boolean;
  featured_image?: string | null;
  variants?: ShopifyVariant[];
}

interface ShopifySuggestProduct {
  title?: string;
  handle?: string;
  url?: string;
  price?: string | number;
  compare_at_price_max?: string | number;
  available?: boolean;
  image?: string | null;
  vendor?: string;
  tags?: string[];
}

/** Palabras de las etiquetas que dicen para quién es (sirven para filtrar "hombre"/"mujer" en el buscador). */
const GENDER_TAG = /^(hombre|mujer|unisex|ni[ñn][oa]s?|infantil|kids?|junior|adulto)$/i;

const originOf = (cfg: ShopifyConfig) => (cfg.origin ?? `https://www.${cfg.domain}`).replace(/\/+$/, "");

const https = (u?: string | null) => (!u ? undefined : u.startsWith("//") ? `https:${u}` : u.startsWith("http") ? u : undefined);
const clp = (v: unknown): CLP | undefined => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

/** "/collections/x/products/zapatilla-abc?variant=1" → "zapatilla-abc". */
export function shopifyHandle(url: string): string | undefined {
  return new URL(url).pathname.match(/\/products\/([^/?#]+)\/?$/)?.[1];
}

export function parseShopifyProduct(json: string, url: string, cfg: ShopifyConfig): ProductSnapshot {
  let p: ShopifyProductJs;
  try {
    p = JSON.parse(json) as ShopifyProductJs;
  } catch {
    throw new AdapterError("parse", "La ficha no trajo JSON", cfg.id);
  }
  if (!p.title || p.price == null) throw new AdapterError("parse", "La ficha no trae título o precio", cfg.id);
  // En /products/<handle>.js los precios vienen en centavos (también en pesos chilenos).
  const price = clp(p.price / 100);
  const before = p.compare_at_price ? clp(p.compare_at_price / 100) : undefined;
  const onSale = price != null && before != null && before > price;
  const variants = p.variants ?? [];
  const barcode = variants.length === 1 ? variants[0]?.barcode?.trim() : undefined;
  return {
    url: `${originOf(cfg)}/products/${p.handle ?? shopifyHandle(url)}`,
    title: p.title.trim(),
    brand: cfg.brand ?? p.vendor,
    sku: variants[0]?.sku?.split("-")[0] || undefined,
    ean: barcode && /^\d{8,14}$/.test(barcode) ? barcode : undefined,
    imageUrl: https(p.featured_image),
    priceNormal: onSale ? before : price,
    priceOffer: onSale ? price : undefined,
    stockStatus: p.available === false ? "out_of_stock" : "in_stock",
    sellerType: "official",
    isOfficialStore: true,
    source: "server",
    fetchedAt: new Date(),
  };
}

export function parseShopifySuggest(json: string, cfg: ShopifyConfig): SearchResult[] {
  let data: { resources?: { results?: { products?: ShopifySuggestProduct[] } } };
  try {
    data = JSON.parse(json);
  } catch {
    return [];
  }
  const out: SearchResult[] = [];
  for (const p of data.resources?.results?.products ?? []) {
    const handle = p.handle ?? (p.url ? shopifyHandle(`https://x${p.url}`) : undefined);
    const price = clp(p.price);
    if (!handle || !p.title || price == null) continue;
    const before = clp(p.compare_at_price_max);
    const onSale = before != null && before > price;
    out.push({
      storeId: cfg.id,
      url: `${originOf(cfg)}/products/${handle}`,
      title: p.title.replace(/\s+/g, " ").trim(),
      brand: cfg.brand ?? p.vendor,
      imageUrl: https(p.image),
      priceNormal: onSale ? before : price,
      priceOffer: onSale ? price : undefined,
      stockStatus: p.available === false ? "out_of_stock" : "in_stock",
      sellerType: "official",
      keywords: (p.tags ?? []).filter((t) => GENDER_TAG.test(t.trim())),
    });
  }
  return out;
}

export function createShopifyAdapter(cfg: ShopifyConfig): StoreAdapter {
  const base = originOf(cfg);
  const searchUrl = (q: string) => `${base}/search?q=${encodeURIComponent(q)}&type=product`;
  const check = async (res: Response) => {
    if (res.status === 404 || res.status === 410) throw new AdapterError("not_found", `HTTP ${res.status}`, cfg.id, res.status);
    const body = await res.text();
    if (looksBlocked(res.status, body.startsWith("{") ? undefined : body)) throw new AdapterError("blocked", `HTTP ${res.status}`, cfg.id, res.status);
    if (!res.ok) throw new AdapterError("network", `HTTP ${res.status}`, cfg.id, res.status);
    return body;
  };
  return {
    id: cfg.id,
    name: cfg.name,
    domain: cfg.domain,
    searchMode: "server",
    searchUrl,
    matchesUrl: (url) => hostMatches(url, cfg.domain) && !!shopifyHandle(url),
    /*
     * Precio de una ficha: se busca su código (handle) en la búsqueda pública. Algunas tiendas Shopify
     * responden 429 a la ficha (/products/x.js) para lectores que no son navegador, pero permiten la búsqueda;
     * no se disfraza el lector ni se insiste (un 429 aquí también frena la tienda completa).
     */
    async getProduct(url: string, ctx: AdapterContext) {
      const handle = shopifyHandle(url);
      if (!handle) throw new AdapterError("not_found", "No es una ficha de producto", cfg.id);
      const u = `${base}/search/suggest.json?q=${encodeURIComponent(handle)}&resources[type]=product&resources[limit]=5`;
      const hit = parseShopifySuggest(await check(await ctx.fetch(u)), cfg).find((r) => r.url === `${base}/products/${handle}`);
      if (!hit) throw new AdapterError("not_found", "La tienda ya no muestra este producto", cfg.id);
      return { ...hit, source: "server", fetchedAt: new Date() };
    },
    async search(query: string, ctx: AdapterContext) {
      const u = `${base}/search/suggest.json?q=${encodeURIComponent(query)}&resources[type]=product&resources[limit]=10`;
      return parseShopifySuggest(await check(await ctx.fetch(u)), cfg);
    },
  };
}

export const vans = createShopifyAdapter({ id: "vans", name: "Vans", domain: "vans.cl", brand: "Vans" });
