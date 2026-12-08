import { sameProduct, tokenize, variantConflict } from "./search";
import type { SearchResult } from "./types";

/*
 * Productos repetidos en la lista de una persona: el mismo modelo pegado desde varias tiendas
 * (Vans, Zapatos.cl y Belsport con el código VN000D7QBA2) debe quedar en UNA tarjeta con varias tiendas.
 */

export interface TwinLink {
  storeId: string;
  url: string;
  title: string;
}

export interface OwnedProduct {
  productId: string;
  brand?: string | null;
  ean?: string | null;
  links: TwinLink[];
}

const asResult = (l: TwinLink, p: Pick<OwnedProduct, "brand" | "ean">): SearchResult => ({
  storeId: l.storeId,
  url: l.url,
  title: l.title.replace(/^Pendiente:\s*/, ""),
  brand: p.brand ?? undefined,
  ean: p.ean ?? undefined,
  stockStatus: "unknown",
});

/**
 * ¿Estos dos grupos de links son el mismo producto? Mismo EAN, mismo código de modelo o mismo modelo y título
 * parecido (las reglas de la búsqueda). Nunca junta dos links de la misma tienda: ahí suelen ser colores o tallas.
 */
export function sameOwnedProduct(a: OwnedProduct, b: OwnedProduct): boolean {
  if (a.ean && b.ean) return a.ean === b.ean;
  const storesA = new Set(a.links.map((l) => l.storeId));
  if (b.links.some((l) => storesA.has(l.storeId))) return false;
  return a.links.some((x) =>
    b.links.some((y) => !variantConflict(x.title, y.title) && sameProduct(asResult(x, a), asResult(y, b))),
  );
}

/**
 * Para unir a mano: las otras tarjetas, de la más parecida a la menos (mismo código o EAN primero; después
 * palabras del nombre en común). `score` va de 0 a 1; ≥ 0.35 se muestra como "parecido".
 */
export function rankJoinCandidates(current: OwnedProduct, owned: OwnedProduct[]): { productId: string; score: number }[] {
  const words = (p: OwnedProduct) => new Set(p.links.flatMap((l) => tokenize(`${p.brand ?? ""} ${l.title.replace(/^Pendiente:\s*/, "")}`)));
  const mine = words(current);
  return owned
    .filter((o) => o.productId !== current.productId)
    .map((o) => {
      if (sameOwnedProduct(current, o)) return { productId: o.productId, score: 1 };
      const theirs = words(o);
      const common = [...mine].filter((w) => theirs.has(w)).length;
      const union = new Set([...mine, ...theirs]).size;
      return { productId: o.productId, score: union ? Math.round((common / union) * 100) / 100 : 0 };
    })
    .sort((a, b) => b.score - a.score);
}

/** Producto ya seguido que es el mismo que `candidate` (o undefined). */
export function findTwin(candidate: OwnedProduct, owned: OwnedProduct[]): string | undefined {
  return owned.find((o) => o.productId !== candidate.productId && sameOwnedProduct(candidate, o))?.productId;
}

/**
 * Pares a unir: [queda, se une]. Queda el que tiene más tiendas (si empatan, el primero de la lista).
 * Cada producto se une una sola vez por pasada; lo que quede repetido se une en la siguiente.
 */
export function duplicatePairs(owned: OwnedProduct[]): [string, string][] {
  const used = new Set<string>();
  const pairs: [string, string][] = [];
  const order = [...owned].sort((a, b) => b.links.length - a.links.length);
  for (const keep of order) {
    if (used.has(keep.productId)) continue;
    for (const other of order) {
      if (other === keep || used.has(other.productId) || used.has(keep.productId)) continue;
      if (sameOwnedProduct(keep, other)) {
        pairs.push([keep.productId, other.productId]);
        used.add(keep.productId);
        used.add(other.productId);
      }
    }
  }
  return pairs;
}
