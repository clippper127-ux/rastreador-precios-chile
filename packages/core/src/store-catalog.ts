import { toCLP } from "./price";
import { normalizeListingUrl } from "./url";
import type { SearchResult } from "./types";

/*
 * Tiendas cuyo buscador no se puede consultar en el momento, pero que muestran todo su catálogo en páginas públicas.
 * Un trabajador lo lee cada pocas horas (store-catalog-once.ts) y el buscador consulta lo guardado.
 */
export interface CatalogStore {
  id: string;
  name: string;
  origin: string;
  /** Página con todos los productos. */
  listing: string;
  /** Dirección de la página n (la primera es la 0). */
  page(n: number): string;
  product: RegExp;
}

export const CATALOG_STORES: CatalogStore[] = [
  {
    id: "belsport",
    name: "Belsport",
    origin: "https://www.belsport.cl",
    listing: "https://www.belsport.cl/Categories/c/belsCategories",
    page: (n) => `https://www.belsport.cl/Categories/c/belsCategories${n ? `?currentPage=${n}` : ""}`,
    product: /\/p\/[A-Z0-9]{6,}$/i,
  },
];

/** Lo que se ve de un producto en el listado. */
export interface CatalogTile {
  href: string;
  text: string;
  image?: string;
  alt?: string;
}

/** Un producto del listado: nombre, precio normal y de oferta. Sin nombre o sin precio, no sirve. */
export function readTile(s: CatalogStore, tile: CatalogTile): SearchResult | undefined {
  let url: URL;
  try {
    url = new URL(tile.href, s.origin);
  } catch {
    return undefined;
  }
  if (!s.product.test(url.pathname)) return undefined;
  const lines = tile.text.split("\n").map((l) => l.trim()).filter(Boolean);
  // Solo líneas que son un precio y nada más: así no se toma una cuota ni "despacho gratis desde $49.990".
  const prices = lines.filter((l) => /^\$\s?\d[\d.]*$/.test(l)).flatMap((l) => toCLP(l) ?? []);
  const at = lines.findIndex((l) => l.startsWith("$"));
  const title = (tile.alt || lines[at - 1] || "").replace(/\s+/g, " ").trim();
  if (!title || title.length > 200 || !prices.length || prices.length > 2) return undefined;
  const [normal, offer] = [Math.max(...prices), Math.min(...prices)];
  return {
    storeId: s.id,
    url: normalizeListingUrl(url.toString()),
    title,
    sku: url.pathname.split("/").at(-1),
    imageUrl: tile.image?.startsWith("https://") ? tile.image : undefined,
    priceNormal: normal,
    ...(offer < normal && { priceOffer: offer }),
    stockStatus: /agotado|sin stock/i.test(tile.text) ? "out_of_stock" : "in_stock",
  };
}
