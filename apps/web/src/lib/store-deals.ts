import "server-only";
import { postUrl } from "@rastreador/core";
import { blockedWord } from "@rastreador/core";
import { schema } from "@rastreador/db";
import { buyLinks } from "@rastreador/db/radar";
import { and, eq, sql } from "drizzle-orm";
import { unstable_cache } from "next/cache";
import { db } from "./db";

/*
 * Radar → Por tienda: lo que publicaron tus canales y grupos en las últimas 24 h, sin repetidos. La base agrupa y
 * devuelve solo la ficha corta (título y precio, no el mensaje completo); se guarda 10 min para no gastar tráfico.
 */

export interface StoreDeal {
  id: number;
  title: string;
  store: string | null;
  price: number;
  before: number | null;
  url: string | null;
  postedAt: Date;
  channel: string;
  /** Mejor precio visto antes en los canales (hace más de 3 días) y en cuántos días se vio. */
  best: number | null;
  bestDays: number;
  /** En cuántos mensajes salió hoy. */
  times: number;
}

export const DEAL_SORTS = ["nuevas", "baratas", "descuento"] as const;
export type DealSort = (typeof DEAL_SORTS)[number];
const LIMIT = 60;

type Row = { id: string; title: string; store: string | null; price_now: number; price_before: number | null; links: string; store_url: string | null; at: number; channel: string | null; best: number | null; best_days: number; times: number };

const read = unstable_cache(
  async (channels: string[], store: string, sort: DealSort) => {
    const ids = sql.join(channels.map((c) => sql`${c}`), sql`, `);
    // La última publicación de cada producto (por su identidad de nombre o de link; si no tiene, por su huella).
    const base = sql`
      with today as (
        select p.*, coalesce(p.price_keys[cardinality(p.price_keys)]::text, p.fingerprint, p.id::text) as same
        from deal_posts p
        where p.channel_id in (${ids}) and p.posted_at > now() - interval '24 hours'
          and p.price_now is not null and p.title is not null and not ('agotada' = any(p.flags))
      ), uniq as (
        select distinct on (same) *, count(*) over (partition by same)::int as times from today order by same, posted_at desc
      )`;
    const order = sort === "baratas" ? sql`better desc, posted_at desc` : sort === "descuento" ? sql`(1 - price_now::float / nullif(price_before, 0)) desc nulls last, posted_at desc` : sql`posted_at desc`;
    const [stores, rows] = await Promise.all([
      db().execute(sql`${base} select store, count(*)::int as n from uniq where store is not null group by store order by n desc limit 24`) as unknown as Promise<{ store: string; n: number }[]>,
      db().execute(sql`${base}
        select * from (
          select u.id::text as id, u.title, u.store, u.price_now, u.price_before, u.times,
            array_to_string(u.links, ' ') as links, u.store_links->0->>'url' as store_url, u.posted_at,
            extract(epoch from u.posted_at)::float8 as at, coalesce(c.title, c.handle) as channel, h.best, coalesce(h.days, 0)::int as best_days,
            coalesce(h.days >= 2 and u.price_now < h.best * 0.99, false) as better
          from uniq u join deal_channels c on c.id = u.channel_id
          left join lateral (
            select min(d.price)::int as best, count(distinct d.day) as days from deal_prices d
            where d.key = any(u.price_keys) and d.day < (now() at time zone 'America/Santiago')::date - 3 and d.day > now() - interval '365 days'
          ) h on true
          where ${store ? sql`u.store = ${store}` : sql`true`}
        ) x order by ${order} limit ${LIMIT}`) as unknown as Promise<Row[]>,
    ]);
    return { stores: stores.map((s) => ({ name: s.store, count: s.n })), rows: [...rows] };
  },
  ["ofertas-por-tienda-v1"],
  { revalidate: 600 },
);

export async function getStoreDeals(userId: string, store: string, sort: DealSort): Promise<{ stores: { name: string; count: number }[]; deals: StoreDeal[] }> {
  const s = schema.dealSubscriptions;
  const [subs, profile] = await Promise.all([
    db().select({ id: s.channelId }).from(s).where(and(eq(s.userId, userId), eq(s.enabled, true))),
    db().query.profiles.findFirst({ where: eq(schema.profiles.id, userId), columns: { radarBlockWords: true, radarCatsAlways: true } }),
  ]);
  if (!subs.length) return { stores: [], deals: [] };
  // Lo guardado 10 min es igual para todos; las palabras que no quieres se quitan aquí.
  const blocked = profile?.radarBlockWords ?? [];
  const { stores, rows } = await read(subs.map((x) => x.id).sort(), store, sort);
  return {
    stores,
    deals: rows.filter((r) => !blockedWord(r.title, blocked, profile?.radarCatsAlways)).map((r) => ({
      id: Number(r.id),
      title: r.title,
      store: r.store,
      price: r.price_now,
      before: r.price_before,
      url: r.store_url ?? buyLinks(r.links.split(" "), [])[0] ?? null,
      postedAt: new Date(r.at * 1000),
      channel: r.channel ?? "Telegram",
      best: r.best,
      bestDays: r.best_days,
      times: r.times,
    })),
  };
}

/** Mensajes fijados de tus grupos (suelen ser cupones o campañas vigentes). */
export async function getPinned(userId: string) {
  const p = schema.dealPosts;
  const s = schema.dealSubscriptions;
  const c = schema.dealChannels;
  const rows = await db()
    .select({ id: p.id, text: sql<string>`left(${p.text}, 280)`, at: p.postedAt, ext: p.externalId, title: c.title, handle: c.handle })
    .from(p)
    .innerJoin(s, and(eq(s.channelId, p.channelId), eq(s.userId, userId), eq(s.enabled, true)))
    .innerJoin(c, eq(c.id, p.channelId))
    .where(eq(p.pinned, true))
    .orderBy(sql`${p.postedAt} desc`)
    .limit(12);
  return rows.map((r) => ({ id: r.id, text: r.text, postedAt: r.at, channel: r.title ?? r.handle ?? "Telegram", url: r.handle ? postUrl(r.handle, r.ext) : null }));
}
