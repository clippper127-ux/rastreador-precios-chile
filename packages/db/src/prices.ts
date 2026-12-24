import { mergeHistory, priceCard, pricePoints, type OwnHistory } from "@rastreador/core";
import { eq, sql } from "drizzle-orm";
import type { Database } from "./client";
import * as schema from "./schema";

/*
 * Historial de precios propio (tabla deal_prices). Escribir es barato; al leer se agrega en la base y bajan pocas
 * filas (el plan gratis de Supabase incluye 5 GB de salida al mes).
 */

type Row = Pick<typeof schema.dealPosts.$inferSelect, "text" | "previewTitle" | "links" | "storeLinks" | "postedAt">;
const source = (p: Row) => ({ ...p, storeLinks: p.storeLinks as { url: string; storeName: string }[] });

/** Columnas de la ficha corta de un mensaje. */
export function cardColumns(p: Row) {
  const c = priceCard(source(p));
  return { store: c.store?.slice(0, 60) ?? null, title: c.title?.slice(0, 160) ?? null, priceNow: c.now ?? null, priceBefore: c.before ?? null, priceKeys: c.keys };
}

/** Suma los precios de estos mensajes: queda el más bajo de cada producto por día. */
export async function savePrices(db: Database, posts: Row[]): Promise<number> {
  const best = new Map<string, { key: number; day: string; price: number }>();
  for (const p of posts)
    for (const x of pricePoints(source(p))) {
      const id = `${x.key}|${x.day}`;
      if (!best.has(id) || best.get(id)!.price > x.price) best.set(id, x);
    }
  const rows = [...best.values()];
  for (let i = 0; i < rows.length; i += 1000)
    await db.execute(sql`
      insert into deal_prices (key, day, price)
      select x.key, x.day, x.price from jsonb_to_recordset(${JSON.stringify(rows.slice(i, i + 1000))}::text::jsonb) as x(key bigint, day date, price int)
      on conflict (key, day) do update set price = least(deal_prices.price, excluded.price)`);
  return rows.length;
}

/** Una oferta suele repetirse unos días al mismo precio: eso no es su historial. */
const SAME_OFFER_DAYS = 3;

/**
 * Historial de cada mensaje antes de esta oferta (último año). Con 5 días o más se ignora un precio absurdo
 * (menos de la mitad de lo habitual: un error de precio de una vez haría ver caro todo lo que venga después).
 */
export async function ownHistory(db: Database, posts: { id: number; priceKeys: number[] }[], opts: { skipDays?: number } = {}): Promise<Map<number, OwnHistory>> {
  const keys = [...new Set(posts.flatMap((p) => p.priceKeys))];
  const out = new Map<number, OwnHistory>();
  if (!keys.length) return out;
  const rows = (await db.execute(sql`
    with h as (
      select key, day, price, count(*) over (partition by key) as n from deal_prices
      where key in (${sql.join(keys.map((k) => sql`${k}::bigint`), sql`, `)})
        and day < (now() at time zone 'America/Santiago')::date - ${opts.skipDays ?? SAME_OFFER_DAYS}::int + ${opts.skipDays === 0 ? 1 : 0}::int and day > now() - interval '365 days'
    ), med as (select key, percentile_disc(0.5) within group (order by price) as mid from h group by key)
    select h.key::text as key, count(*)::int as days, min(price)::int as min,
      ((array_agg(day order by price, day desc))[1])::text as min_day, min(day)::text as first_day, (array_agg(price order by day))[1]::int as first_price
    from h join med on med.key = h.key where h.n < 5 or h.price >= med.mid * 0.5
    group by h.key`)) as unknown as { key: string; days: number; min: number; min_day: string; first_day: string; first_price: number }[];
  // Mediodía UTC: el día queda igual en Chile y en el servidor.
  const at = (d: string) => new Date(`${d}T12:00:00Z`);
  const byKey = new Map(rows.map((r) => [Number(r.key), { min: r.min, minAt: at(r.min_day), first: at(r.first_day), firstPrice: r.first_price, days: r.days }]));
  for (const p of posts) {
    const h = mergeHistory(p.priceKeys.map((k) => byKey.get(k)).filter((x) => x !== undefined));
    if (h) out.set(p.id, h);
  }
  return out;
}

const CURSOR = "precios_v1";

/**
 * Una sola vez: arma el historial con los mensajes ya guardados, por partes y con tope de tiempo (sigue en la
 * próxima pasada desde donde quedó). También completa la ficha corta de los últimos 3 días.
 */
export async function backfillPrices(db: Database, budgetMs = 60_000): Promise<number> {
  const [state] = await db.select().from(schema.botState).where(eq(schema.botState.id, CURSOR));
  if (state?.lastUpdateId === -1) return 0;
  const until = Date.now() + budgetMs;
  let from = state?.lastUpdateId ?? 0;
  let total = 0;
  const p = schema.dealPosts;
  while (Date.now() < until) {
    const rows = await db
      .select({ id: p.id, text: p.text, previewTitle: p.previewTitle, links: p.links, storeLinks: p.storeLinks, postedAt: p.postedAt })
      .from(p)
      .where(sql`${p.id} > ${from} and cardinality(${p.prices}) > 0`)
      .orderBy(p.id)
      .limit(1000);
    if (rows.length) {
      total += await savePrices(db, rows);
      const recent = rows.filter((r) => Date.now() - r.postedAt.getTime() < 3 * 86_400_000).map((r) => ({ id: r.id, ...cardColumns(r) }));
      if (recent.length)
        await db.execute(sql`
          update deal_posts d set store = x.store, title = x.title, price_now = x."priceNow", price_before = x."priceBefore",
            price_keys = array(select jsonb_array_elements_text(x."priceKeys")::bigint)
          from jsonb_to_recordset(${JSON.stringify(recent)}::text::jsonb) as x(id bigint, store text, title text, "priceNow" int, "priceBefore" int, "priceKeys" jsonb)
          where d.id = x.id`);
    }
    from = rows.length < 1000 ? -1 : rows.at(-1)!.id;
    await db
      .insert(schema.botState)
      .values({ id: CURSOR, lastUpdateId: from })
      .onConflictDoUpdate({ target: schema.botState.id, set: { lastUpdateId: from, updatedAt: new Date() } });
    if (from === -1) break;
  }
  return total;
}
