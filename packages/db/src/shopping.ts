import { adapterById, GROCERY_STORES, LIST_MAX, OPEN_SHOPS, parseShoppingLine, pickBasket, summarizeBasket, type BasketRow, type BasketSummary, type SearchResult } from "@rastreador/core";
import { and, asc, eq } from "drizzle-orm";
import type { Database } from "./client";
import * as schema from "./schema";
import { searchOneStore } from "./store-search";

/* Lista de compras: se guarda por persona y se compara en Jumbo, Santa Isabel, Acuenta y Farmacias Ahumada. */

const s = schema.shoppingItems;

export const groceryName = (id: string) => OPEN_SHOPS.find((x) => x.id === id)?.name ?? adapterById(id)?.name ?? id;

export const listShopping = (db: Database, userId: string) => db.select().from(s).where(eq(s.userId, userId)).orderBy(asc(s.createdAt), asc(s.id));

/** Agrega varias cosas (una por línea, o separadas por coma). Si ya estaba, actualiza la cantidad. */
export async function addShopping(db: Database, userId: string, text: string): Promise<{ added: string[]; bad: string[]; full: boolean }> {
  const lines = text.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean).slice(0, 40);
  const have = new Set((await listShopping(db, userId)).map((x) => x.name));
  const added: string[] = [];
  const bad: string[] = [];
  let full = false;
  for (const line of lines) {
    const item = parseShoppingLine(line);
    if (!item) {
      bad.push(line.slice(0, 40));
      continue;
    }
    const name = item.name.toLowerCase();
    if (!have.has(name) && have.size >= LIST_MAX) {
      full = true;
      continue;
    }
    await db.insert(s).values({ userId, name, qty: item.qty }).onConflictDoUpdate({ target: [s.userId, s.name], set: { qty: item.qty } });
    have.add(name);
    added.push(name);
  }
  return { added, bad, full };
}

export async function removeShopping(db: Database, userId: string, id: number): Promise<void> {
  await db.delete(s).where(and(eq(s.id, id), eq(s.userId, userId)));
}

export interface Comparison {
  rows: BasketRow[];
  summary: BasketSummary;
  /** Tiendas que no respondieron, o cosas que no alcanzaron a revisarse. */
  failed: string[];
  pending: string[];
}

export type StoreLookup = (storeId: string, query: string) => Promise<SearchResult[] | undefined>;

/** Busca cada cosa en cada tienda: las tiendas en paralelo; dentro de cada una, de a una y con pausa. */
export async function compareShopping(items: { name: string; qty: number }[], lookup: StoreLookup, opts: { budgetMs?: number; gapMs?: number } = {}): Promise<Comparison> {
  const until = Date.now() + (opts.budgetMs ?? 45_000);
  const found = new Map<string, Record<string, SearchResult[]>>(items.map((i) => [i.name, {}]));
  const pending = new Set<string>();
  const failed: string[] = [];
  await Promise.all(
    GROCERY_STORES.map(async (store) => {
      let errors = 0;
      for (const [n, item] of items.entries()) {
        // Dos fallas seguidas: la tienda no está respondiendo y no se insiste.
        if (errors >= 2) break;
        if (Date.now() > until) {
          pending.add(item.name);
          continue;
        }
        if (n) await new Promise((r) => setTimeout(r, opts.gapMs ?? 500));
        const r = await lookup(store, item.name);
        if (!r) errors++;
        else {
          errors = 0;
          found.get(item.name)![store] = r;
        }
      }
      if (errors >= 2) failed.push(store);
    }),
  );
  const rows = items.map((i) => ({ ...i, picks: pickBasket(i.name, found.get(i.name)!) }));
  return { rows, summary: summarizeBasket(rows, GROCERY_STORES), failed, pending: [...pending] };
}

/** Consulta a una tienda para la lista: límite propio, más alto que el del buscador porque son varias cosas seguidas. */
export const shoppingLookup =
  (db: Database): StoreLookup =>
  async (storeId, query) => {
    const r = await searchOneStore(db, storeId, query, { limit: 40 });
    return r.status === "ok" || r.status === "cached" ? r.results : undefined;
  };
