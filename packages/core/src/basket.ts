import { bestPriceNoCard } from "./price";
import { isMeasureToken, matchesQuery, measureLabel, parseQuery, tokenize, variantOf } from "./search";
import type { SearchResult } from "./types";

/*
 * Lista de compras: dónde conviene comprar varias cosas juntas. Para que la comparación sea justa, si no dices el
 * tamaño se usa el más común entre las tiendas (no se compara un arroz de 1 kg con uno de 5 kg).
 */

export interface ShoppingLine {
  name: string;
  qty: number;
}

export const LIST_MAX = 20;

/** "2 leche sin lactosa 1 litro", "arroz x3", "pan". */
export function parseShoppingLine(line: string): ShoppingLine | undefined {
  let name = line.replace(/^(?:[\s\-•*✔✅▪]|\uFE0F)+/u, "").replace(/\s+/g, " ").trim().slice(0, 60);
  let qty = 1;
  // "12 huevos" es una bandeja de 12, no 12 bandejas.
  const eggs = name.match(/^(\d{1,2})\s+(huevos?.*)$/i);
  if (eggs) return { name: `${eggs[2]} ${eggs[1]} un`, qty: 1 };
  const before = name.match(/^(\d{1,2})\s*(?:x\s+|un\.?\s+|unidades?\s+(?:de\s+)?)?(?=[a-záéíóúñ]{2})(?!(?:kg|kilos?|g|gr|l|lt|litros?|ml|cc)\b)/i);
  const after = name.match(/\s+x\s?(\d{1,2})$/i);
  if (before) {
    qty = Number(before[1]);
    name = name.slice(before[0].length).trim();
  } else if (after) {
    qty = Number(after[1]);
    name = name.slice(0, -after[0].length).trim();
  }
  if (!parseQuery(name).tokens.some((t) => /[a-z]{3,}/.test(t)) || /\d(?:[ -]?\d){7}/.test(name)) return undefined;
  return { name, qty: Math.min(20, Math.max(1, qty)) };
}

export interface BasketPick {
  title: string;
  price: number;
  url: string;
  imageUrl?: string;
  /** Tamaño, si no es el mismo que en las demás tiendas. */
  otherSize?: string;
}

const sizeOf = (title: string) => variantOf(title).find((t) => /(g|ml|un)$/.test(t) && !/gb$/.test(t));

/** Lo más barato de cada tienda para un producto, en el mismo tamaño. */
export function pickBasket(name: string, byStore: Record<string, SearchResult[]>): Record<string, BasketPick> {
  const q = parseQuery(name);
  const asked = tokenize(name).some(isMeasureToken);
  const options = Object.entries(byStore).flatMap(([store, list]) =>
    list.flatMap((r) => {
      const price = bestPriceNoCard(r);
      if (!price || r.stockStatus === "out_of_stock" || !matchesQuery(q, r.title, r.brand)) return [];
      return [{ store, r, price, size: sizeOf(r.title) }];
    }),
  );
  let size: string | undefined;
  if (!asked) {
    const seen = new Map<string, { stores: Set<string>; n: number }>();
    for (const o of options)
      if (o.size) {
        const s = seen.get(o.size) ?? { stores: new Set<string>(), n: 0 };
        s.stores.add(o.store);
        s.n++;
        seen.set(o.size, s);
      }
    size = [...seen].sort(([, a], [, b]) => b.stores.size - a.stores.size || b.n - a.n)[0]?.[0];
  }
  const out: Record<string, BasketPick> = {};
  for (const store of Object.keys(byStore)) {
    const mine = options.filter((o) => o.store === store).sort((a, b) => a.price - b.price);
    const best = (size && mine.find((o) => o.size === size)) || mine[0];
    if (best)
      out[store] = {
        title: best.r.title,
        price: best.price,
        url: best.r.url,
        ...(best.r.imageUrl && { imageUrl: best.r.imageUrl }),
        ...(size && best.size !== size && { otherSize: best.size ? measureLabel(best.size) : "tamaño no indicado" }),
      };
  }
  return out;
}

export interface BasketRow extends ShoppingLine {
  picks: Record<string, BasketPick>;
}

export interface BasketTotal {
  store: string;
  /** Suma de lo que esa tienda sí tiene (precio × cantidad). */
  total: number;
  found: number;
  missing: string[];
}

export interface BasketSummary {
  /** De más completa a menos; con lo mismo, la más barata primero. */
  stores: BasketTotal[];
  /** Comprando cada cosa donde está más barata. */
  split: { total: number; stores: string[] };
  /** Cuánto se ahorra repartiendo, comparado con la mejor tienda (solo lo que esa tienda tiene). */
  splitSaves: number;
  nowhere: string[];
}

export function summarizeBasket(rows: BasketRow[], stores: string[]): BasketSummary {
  const totals = stores
    .map((store): BasketTotal => {
      const have = rows.filter((r) => r.picks[store]);
      return { store, total: have.reduce((n, r) => n + r.picks[store]!.price * r.qty, 0), found: have.length, missing: rows.filter((r) => !r.picks[store]).map((r) => r.name) };
    })
    .filter((t) => t.found)
    .sort((a, b) => b.found - a.found || a.total - b.total);
  const cheapest = (r: BasketRow) => Object.entries(r.picks).sort((a, b) => a[1].price - b[1].price)[0];
  const best = rows.flatMap((r) => {
    const c = cheapest(r);
    return c ? [{ store: c[0], total: c[1].price * r.qty, row: r }] : [];
  });
  const top = totals[0];
  return {
    stores: totals,
    split: { total: best.reduce((n, b) => n + b.total, 0), stores: [...new Set(best.map((b) => b.store))] },
    splitSaves: top ? top.total - best.filter((b) => b.row.picks[top.store]).reduce((n, b) => n + b.total, 0) : 0,
    nowhere: rows.filter((r) => !cheapest(r)).map((r) => r.name),
  };
}
