import { bestPriceNoCard, parseQuery, sameOffer, type SearchResult } from "@rastreador/core";
import type { Database } from "./client";
import { searchServerStores, searchSoloTodo } from "./store-search";

/*
 * ¿El mismo producto está más barato en otra tienda ahora? Se mira justo antes de avisar una oferta destacada: un "76 %
 * menos" no es oferta si otras tiendas lo venden a ese precio o menos. Solo cuenta el mismo producto (sameOffer).
 */

export interface CheaperElsewhere {
  storeId: string;
  price: number;
}

/** El más barato de los resultados que son el mismo producto, si le gana a la oferta. */
export function cheaperIn(offer: { title: string; price: number; url?: string }, results: SearchResult[]): CheaperElsewhere | undefined {
  return results
    .flatMap((r) => {
      const price = bestPriceNoCard(r);
      // Menos de la mitad: suele ser otro formato, un repuesto o una copia. No se usa para descartar.
      if (!price || r.url === offer.url || r.stockStatus === "out_of_stock" || price > offer.price * 0.97 || price < offer.price * 0.5) return [];
      return sameOffer({ title: offer.title }, { title: r.title, brand: r.brand }) ? [{ storeId: r.storeId, price }] : [];
    })
    .sort((a, b) => a.price - b.price)[0];
}

export async function cheaperElsewhere(db: Database, offer: { title: string; price: number; url?: string }): Promise<CheaperElsewhere | undefined> {
  // "Genérico" no es parte del nombre, y los títulos largos no calzan en los buscadores.
  const q = parseQuery(offer.title.replace(/^gen[eé]ric[oa]s?\s+/i, "").split(/\s+/).slice(0, 7).join(" "));
  if (q.tokens.length < 2) return undefined;
  const [stores, solotodo] = await Promise.all([searchServerStores(db, q).catch(() => []), searchSoloTodo(db, q).catch(() => undefined)]);
  return cheaperIn(offer, [...stores.flatMap((s) => s.results), ...(solotodo?.results ?? [])]);
}
