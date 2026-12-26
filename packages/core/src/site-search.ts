import type { AdapterContext } from "./adapter";
import { createShopifyAdapter } from "./adapters/shopify";
import { parsePharmacyVtex } from "./pharmacy";
import { parseWooSearch, type SearchSource } from "./shop-search";
import type { SearchResult } from "./types";

/*
 * Buscador de las tiendas que la persona agrega pegando un link ("web:<dominio>"). Solo se usan las búsquedas
 * públicas y documentadas de las tres plataformas más comunes; la dirección queda en `stores.search_url_template`.
 * Quien llama revisa robots.txt.
 */

const PATHS = {
  shopify: "/search/suggest.json?q={query}&resources[type]=product&resources[limit]=10",
  woo: "/wp-json/wc/store/v1/products?search={query}&per_page=10",
  vtex: "/api/catalog_system/pub/products/search?ft={query}&_from=0&_to=9",
} as const;
type Platform = keyof typeof PATHS;

/** Plataforma de la tienda según el HTML de una ficha. */
export function platformOf(html: string): Platform | undefined {
  if (/cdn\.shopify\.com|Shopify\.shop\b/i.test(html)) return "shopify";
  if (/wp-content\/plugins\/woocommerce|class="[^"]*\bwoocommerce\b/i.test(html)) return "woo";
  if (/vteximg\.com\.br|vtexassets\.com|vtex-storecomponents/i.test(html)) return "vtex";
  return undefined;
}

export const siteSearchTemplate = (platform: Platform, origin: string) => origin.replace(/\/+$/, "") + PATHS[platform];

/** Fuente de búsqueda de una tienda agregada. `undefined` si su dirección no es de una plataforma conocida. */
export function siteSearch(store: { id: string; name: string; domain: string; template: string | null }): SearchSource | undefined {
  const platform = (Object.keys(PATHS) as Platform[]).find((p) => store.template?.endsWith(PATHS[p]));
  if (!platform || !URL.canParse(store.template!)) return undefined;
  const { origin } = new URL(store.template!);
  const searchUrl = (q: string) => store.template!.replace("{query}", encodeURIComponent(q));
  if (platform === "shopify") {
    const shop = createShopifyAdapter({ id: store.id, name: store.name, domain: store.domain, origin });
    return { id: store.id, name: store.name, searchUrl, search: (q, ctx) => shop.search!(q, ctx), pool: "shopify" };
  }
  const search = async (q: string, ctx: AdapterContext): Promise<SearchResult[]> => {
    const res = await ctx.fetch(searchUrl(q));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.text();
    if (platform === "woo") return parseWooSearch(json, store.id);
    return parsePharmacyVtex(json, store.id).map((r) => ({ ...r, active: undefined }));
  };
  return { id: store.id, name: store.name, searchUrl, search };
}
