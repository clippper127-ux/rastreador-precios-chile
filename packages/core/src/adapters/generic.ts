import { AdapterError, looksBlocked, type AdapterContext, type StoreAdapter } from "../adapter";
import { toCLP } from "../price";
import { foldText } from "../search";
import { availabilityToStock, extractJsonLd, findJsonLdOfType, parseJsonLdProduct } from "../structured";
import type { CLP, ProductSnapshot } from "../types";
import { hostMatches } from "../url";
import { strikePriceAfter } from "./cencosud";
import { createShopifyAdapter, shopifyHandle } from "./shopify";

/*
 * Tiendas agregadas por el usuario desde la web (id "web:<dominio>"), sin adaptador propio.
 * Lee la ficha con estándares que publican casi todas las tiendas para Google:
 *   1) JSON-LD schema.org/Product, 2) metadatos de precio (og/product:price), 3) Shopify (búsqueda pública).
 * Nunca usa APIs internas ni se salta protecciones: si la tienda bloquea o no publica el precio, no se puede.
 */

export const SITE_PREFIX = "web:";

export function siteStoreId(host: string): string {
  return `${SITE_PREFIX}${host.toLowerCase().replace(/^www\./, "")}`;
}

export function isSiteStore(id: string): boolean {
  return id.startsWith(SITE_PREFIX);
}

const META = (html: string, key: string): string | undefined => {
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const a = html.match(new RegExp(`<meta[^>]+(?:property|name|itemprop)=["']${esc}["'][^>]*content=["']([^"']+)["']`, "i"))?.[1];
  const b = html.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name|itemprop)=["']${esc}["']`, "i"))?.[1];
  return (a ?? b)?.trim();
};

const decode = (s?: string) =>
  s?.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();

/** Nombre del sitio para mostrar ("Belsport", "Zapatos.cl"): og:site_name o el dominio. */
export function siteName(html: string, host: string): string {
  const og = decode(META(html, "og:site_name"));
  if (og && og.length <= 40) return og;
  const h = host.replace(/^www\./, "");
  return h.charAt(0).toUpperCase() + h.slice(1);
}

/**
 * El producto de esta página. Algunas tiendas describen también los "relacionados", a veces solo esos: uno que declara
 * otra dirección y tiene otro nombre no es el de la ficha.
 */
function ownProduct<T>(nodes: T[], html: string, url: string): T | undefined {
  const words = (s: string) => new Set(foldText(s).split(/[^a-z0-9]+/).filter((w) => w.length > 2));
  const page = words(decode(META(html, "og:title") ?? html.match(/<title[^>]*>([^<]+)/i)?.[1]) ?? "");
  const pathOf = (u: unknown) => {
    try {
      return typeof u === "string" ? new URL(u, url).pathname.replace(/\/+$/, "") : undefined;
    } catch {
      return undefined;
    }
  };
  const here = pathOf(url);
  const isOther = (n: T) => {
    const x = n as { name?: unknown; url?: unknown; mainEntityOfPage?: unknown };
    const main = x.mainEntityOfPage as { "@id"?: unknown } | string | undefined;
    const path = pathOf(x.url) ?? pathOf(typeof main === "object" ? main?.["@id"] : main);
    if (!path || path === here || !page.size || typeof x.name !== "string") return false;
    const name = [...words(x.name)];
    return name.filter((w) => page.has(w)).length < name.length / 2;
  };
  return nodes.find((n) => !isOther(n));
}

/** Ficha de cualquier tienda que publique JSON-LD o metadatos de precio. Lanza "parse" si no hay precio. */
export function parseGenericProduct(html: string, url: string, storeId: string): ProductSnapshot {
  const node = ownProduct(findJsonLdOfType(extractJsonLd(html), "Product"), html, url);
  const ld = node ? parseJsonLdProduct(node) : undefined;

  const metaPrice = toCLP(META(html, "product:price:amount") ?? META(html, "og:price:amount") ?? META(html, "tiendanube:price") ?? META(html, "price"));
  const currency = META(html, "product:price:currency") ?? META(html, "og:price:currency");
  const price: CLP | undefined = ld?.price ?? (currency && currency !== "CLP" ? undefined : metaPrice);
  const title = ld?.title ?? decode(META(html, "og:title")) ?? decode(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1]?.replace(/<[^>]+>/g, ""));
  if (!title || price == null) throw new AdapterError("parse", "La ficha no publica nombre y precio en un formato estándar", storeId);

  // "Precio antes": el de lista del JSON-LD, el del estado VTEX o el primer tachado después del título.
  const afterTitle = html.slice(Math.max(0, html.search(/<h1[\s>]/)));
  const stateList = toCLP(html.match(/priceRange\.listPrice":\{"highPrice":(\d+)/)?.[1]);
  const before = [ld?.listPrice, stateList, strikePriceAfter(afterTitle, price)].find((p): p is CLP => p != null && p > price);

  const metaStock = META(html, "product:availability") ?? META(html, "og:availability");
  return {
    url,
    title: title.replace(/\s+/g, " ").slice(0, 200),
    brand: ld?.brand,
    sku: ld?.sku,
    ean: ld?.ean,
    imageUrl: ld?.imageUrl ?? META(html, "og:image"),
    priceNormal: before ?? price,
    priceOffer: before != null ? price : undefined,
    stockStatus: ld ? ld.stockStatus : metaStock ? availabilityToStock(metaStock.replace(/\s+/g, "")) : "unknown",
    sellerType: "store",
    source: "server",
    fetchedAt: new Date(),
  };
}

/** Adaptador para una tienda agregada desde la web. La búsqueda va por link (no sabemos si la permiten). */
export function createSiteAdapter(storeId: string, name?: string): StoreAdapter {
  const domain = storeId.slice(SITE_PREFIX.length);
  return {
    id: storeId,
    name: name ?? domain,
    domain,
    searchMode: "link",
    searchUrl: (q) => `https://${domain}/search?q=${encodeURIComponent(q)}`,
    matchesUrl: (url) => hostMatches(url, domain),
    async getProduct(url: string, ctx: AdapterContext) {
      const res = await ctx.fetch(url);
      if (res.status === 404 || res.status === 410) throw new AdapterError("not_found", `HTTP ${res.status}`, storeId, res.status);
      const html = await res.text();
      if (looksBlocked(res.status, html) && !/ld\+json/i.test(html)) throw new AdapterError("blocked", `HTTP ${res.status}`, storeId, res.status);
      try {
        return parseGenericProduct(html, url, storeId);
      } catch (err) {
        // Tiendas Shopify sin JSON-LD: precio desde su búsqueda pública, con el código del producto.
        if (!shopifyHandle(url) || !/shopify/i.test(html)) throw err;
        const origin = new URL(url).origin;
        const shop = createShopifyAdapter({ id: storeId, name: name ?? domain, domain, origin });
        return { ...(await shop.getProduct(url, ctx)), url };
      }
    },
  };
}
