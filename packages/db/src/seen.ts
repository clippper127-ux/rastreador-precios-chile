import { priceCard, sameOffer, type OwnHistory } from "@rastreador/core";
import { sql } from "drizzle-orm";
import type { Database } from "./client";
import { ownHistory } from "./prices";
import { buyLinks, originalMessageUrl } from "./radar";

/*
 * Historial de los canales para el buscador: qué precio tuvo cada resultado en los canales y grupos de la persona.
 * 1) mensajes del último mes que nombran lo buscado (la base filtra; bajan pocos y recortados);
 * 2) los que son el mismo producto (sameOffer) dicen su identidad en deal_prices, que tiene el historial largo.
 */

export interface Mention {
  id: number;
  title: string;
  price: number | null;
  store: string | null;
  url: string | null;
  postedAt: Date;
  keys: number[];
}

const DAYS = 30;
const LIMIT = 80;

export async function channelMentions(db: Database, channels: string[], words: string[]): Promise<Mention[]> {
  if (!channels.length || !words.length) return [];
  const has = words.map((w) => sql`translate(lower(p.text), 'áéíóúü', 'aeiouu') like ${`%${w.replace(/[\\%_]/g, "")}%`}`);
  const rows = (await db.execute(sql`
    select p.id::text as id, left(p.text, 500) as text, p.preview_title, array_to_string(p.links, ' ') as links,
      p.store_links->0->>'url' as store_url, p.store_links->0->>'storeName' as store_name, extract(epoch from p.posted_at)::float8 as at,
      'agotada' = any(p.flags) as gone
    from deal_posts p
    where p.channel_id in (${sql.join(channels.map((c) => sql`${c}`), sql`, `)}) and p.posted_at > now() - make_interval(days => ${DAYS})
      and cardinality(p.prices) > 0 and ${sql.join(has, sql` and `)}
    order by p.posted_at desc limit ${LIMIT}`)) as unknown as {
    id: string; text: string; preview_title: string | null; links: string; store_url: string | null; store_name: string | null; at: number; gone: boolean;
  }[];
  return rows.flatMap((r) => {
    const links = r.links ? r.links.split(" ") : [];
    const storeLinks = r.store_url ? [{ url: r.store_url, storeName: r.store_name ?? "" }] : [];
    const postedAt = new Date(r.at * 1000);
    const c = priceCard({ text: r.text, previewTitle: r.preview_title, links, storeLinks, postedAt });
    if (!c.title || !c.keys.length) return [];
    return [{ id: Number(r.id), title: c.title, price: r.gone ? null : (c.now ?? null), store: c.store ?? null, url: r.store_url ?? buyLinks(links, [])[0] ?? null, postedAt, keys: c.keys }];
  });
}

export interface DayPost {
  text: string;
  links: string[];
  postedAt: Date;
  url?: string;
}

/** Mensajes cortos del último mes que nombran un día y un porcentaje (la base filtra: son unos 60 de 40.000). */
export async function dayPosts(db: Database, channels: string[]): Promise<DayPost[]> {
  if (!channels.length) return [];
  const rows = (await db.execute(sql`
    select left(p.text, 600) as text, array_to_string(p.links[1:3], ' ') as links, extract(epoch from p.posted_at)::float8 as at,
      p.external_id as ext, c.handle, c.chat_id::text as chat
    from deal_posts p join deal_channels c on c.id = p.channel_id
    where p.channel_id in (${sql.join(channels.map((c) => sql`${c}`), sql`, `)}) and p.posted_at > now() - interval '28 days'
      and length(p.text) <= 600 and p.text ~ '[0-9] ?%' and p.text ~* ${"\\m(lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bados?|domingos?)\\M"}
    order by p.posted_at desc limit 120`)) as unknown as { text: string; links: string; at: number; ext: number; handle: string | null; chat: string | null }[];
  return rows.map((r) => {
    const url = originalMessageUrl({ handle: r.handle, chatId: r.chat ? Number(r.chat) : null }, Number(r.ext));
    return { text: r.text, links: r.links ? r.links.split(" ") : [], postedAt: new Date(r.at * 1000), ...(url && { url }) };
  });
}

export interface Seen extends Pick<OwnHistory, "min" | "minAt" | "days"> {
  /** Oferta de las últimas 36 h en los canales, si la hay. */
  live?: { price: number; store: string | null; url: string; postedAt: Date };
}

/** Historial de cada producto del buscador (por su `key`). Solo aparecen los que se vieron en los canales. */
export async function seenInChannels(db: Database, mentions: Mention[], products: { key: string; brand?: string | null; titles: string[] }[]): Promise<Record<string, Seen>> {
  const hits = products.flatMap((p, i) => {
    const same = mentions.filter((m) => p.titles.some((t) => sameOffer({ title: m.title }, { title: t, brand: p.brand })));
    return same.length ? [{ id: i, key: p.key, same, priceKeys: [...new Set(same.flatMap((m) => m.keys))] }] : [];
  });
  const history = await ownHistory(db, hits, { skipDays: 0 });
  const out: Record<string, Seen> = {};
  for (const h of hits) {
    const own = history.get(h.id);
    if (!own) continue;
    const live = h.same
      .filter((m) => m.price && m.url && Date.now() - m.postedAt.getTime() < 36 * 3_600_000)
      .sort((a, b) => a.price! - b.price!)[0];
    out[h.key] = { min: own.min, minAt: own.minAt, days: own.days, ...(live && { live: { price: live.price!, store: live.store, url: live.url!, postedAt: live.postedAt } }) };
  }
  return out;
}
