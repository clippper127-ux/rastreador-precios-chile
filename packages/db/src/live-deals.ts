import {
  adapterById,
  bestPriceWithCard,
  dealCard,
  detectStore,
  falabellaSearch,
  liveState,
  pickSameProduct,
  soldOutHeader,
  type AdapterContext,
  type LiveState,
  type SearchResult,
} from "@rastreador/core";
import { eq, sql } from "drizzle-orm";
import type { Database } from "./client";
import * as schema from "./schema";
import { robotsAllow } from "./sites";
import { checkDealStock, ENDED, SOLD_OUT } from "./stock-check";

/*
 * Radar → Enviadas: ¿la oferta que se mandó sigue viva? Para lo enviado en los últimos 7 días, en este orden:
 *  1. Los canales publicaron de nuevo el mismo link: su precio más reciente. Sirve para cualquier tienda.
 *  2. Lo que permite cada tienda antes de avisar (stock-check.ts): grupo, lector propio, SoloTodo.
 *  3. El buscador de la tienda, solo si aparece EXACTAMENTE el mismo producto (sameProductName).
 * Muchos links pasan por sitios con captcha: no se intenta saltarlos, esa oferta queda "sin confirmar".
 * Si no se consigue un dato nuevo, se conserva el anterior con su fecha.
 */

const DAYS = 7;

/** Tiendas con buscador abierto. Sodimac y Tottus venden en el mismo sitio de Falabella. */
const SEARCHERS: Record<string, "falabella" | "hites"> = { Falabella: "falabella", Sodimac: "falabella", Tottus: "falabella", Hites: "hites" };

export interface LiveSummary {
  checked: number;
  alive: number;
  up: number;
  out: number;
  unknown: number;
}

interface Found {
  state: LiveState;
  price?: number;
  via: "canal" | "grupo" | "tienda" | "solotodo";
  url?: string;
  at: Date;
}

export async function refreshSentDeals(db: Database, ctx: AdapterContext, opts: { limit?: number; gapMs?: number; budgetMs?: number } = {}): Promise<LiveSummary> {
  const sum: LiveSummary = { checked: 0, alive: 0, up: 0, out: 0, unknown: 0 };
  const until = Date.now() + (opts.budgetMs ?? 4 * 60_000);
  const p = schema.dealPosts;
  const posts = await db
    .select({ id: p.id, channelId: p.channelId, externalId: p.externalId, postedAt: p.postedAt, text: p.text, previewTitle: p.previewTitle, links: p.links, storeLinks: p.storeLinks, fingerprint: p.fingerprint, flags: p.flags, liveAt: p.liveAt })
    .from(p)
    .where(
      sql`exists (select 1 from deal_matches m where m.post_id = ${p.id} and m.sent_at > now() - make_interval(days => ${DAYS}))
        and (${p.liveTriedAt} is null or ${p.liveTriedAt} < now() - case
          when ${p.liveState} is null and ${p.postedAt} < now() - interval '2 days' then interval '1 day'
          else interval '6 hours' end)
        and ${p.liveState} is distinct from 'out' and not (${ENDED} = any(${p.flags}))`,
    )
    .orderBy(sql`${p.liveTriedAt} asc nulls first, ${p.postedAt} desc`)
    .limit(opts.limit ?? 40);
  if (!posts.length) return sum;

  const again = await postedAgain(db, posts.map((x) => x.id));
  const search = storeSearch(ctx, opts.gapMs ?? 4_000);

  for (const post of posts) {
    if (Date.now() > until) break;
    const stores = post.storeLinks as { url: string; storeName: string }[];
    const store = stores[0]?.storeName ?? detectStore(post.text, post.links);
    const card = dealCard({ text: post.text, previewTitle: post.previewTitle, links: [...stores.map((s) => s.url), ...post.links], store });
    const found = (await fromStore()) ?? fromChannel();
    await db
      .update(p)
      .set({
        liveTriedAt: new Date(),
        ...(found && { liveState: found.state, livePrice: found.price ?? null, liveVia: found.via, liveAt: found.at }),
        // El link directo se conserva aunque el dato nuevo venga de un canal.
        ...(found?.url && { liveUrl: found.url }),
        ...(found?.state === "out" && !post.flags.includes(SOLD_OUT) && { flags: [...post.flags, SOLD_OUT] }),
      })
      .where(eq(p.id, post.id));
    sum.checked++;
    sum[!found ? "unknown" : found.state === "in" ? "alive" : found.state]++;

    /** Lo que dice la tienda (o el grupo) ahora mismo. */
    async function fromStore(): Promise<Found | undefined> {
      const s = await checkDealStock(db, post).catch(() => undefined);
      if (s?.state === "out") return { state: "out", via: s.via === "grupo" ? "grupo" : "tienda", at: new Date() };
      if (s?.state === "in") return { state: liveState(card.now, s.price), price: s.price, via: s.via === "solotodo" ? "solotodo" : "tienda", url: stores[0]?.url, at: new Date() };
      const where = store ? SEARCHERS[store] : undefined;
      if (!where || !card.title || !card.now) return undefined;
      const results = await search(where, card.title);
      const same = pickSameProduct({ title: card.title, price: card.now }, results, (r) => (r.stockStatus === "out_of_stock" ? undefined : bestPriceWithCard(r)));
      return same && { state: liveState(card.now, same.price), price: same.price, via: "tienda", url: same.hit.url, at: new Date() };
    }

    /** El mismo link publicado de nuevo después: vale lo que decía ese último mensaje. */
    function fromChannel(): Found | undefined {
      const last = again.get(post.id);
      // Un mensaje anterior a lo último que se supo no agrega nada.
      if (!last || (post.liveAt && last.at <= post.liveAt)) return undefined;
      if (soldOutHeader(last.text)) return { state: "out", via: "canal", at: last.at };
      const price = dealCard({ text: last.text, previewTitle: last.previewTitle, links: post.links, store }).now;
      return price ? { state: liveState(card.now, price), price, via: "canal", at: last.at } : undefined;
    }
  }
  return sum;
}

/** Última vez que se publicó el mismo link de producto en cualquier canal, después de cada mensaje. */
async function postedAgain(db: Database, ids: number[]): Promise<Map<number, { text: string; previewTitle: string | null; at: Date }>> {
  const rows = (await db.execute(sql`
    with mine as (
      select d.id, d.posted_at, l.url from deal_posts d, unnest(d.links) l(url)
      where d.id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)}) and l.url ~ '/(product|products|p|articulo)/'
    ), later as (
      select d.id, d.posted_at, l.url from deal_posts d, unnest(d.links) l(url)
      where d.posted_at > now() - make_interval(days => ${DAYS + 1}) and l.url in (select url from mine)
    ), last as (
      select distinct on (m.id) m.id, a.id as again_id from mine m
      join later a on a.url = m.url and a.id <> m.id and a.posted_at > m.posted_at + interval '10 minutes'
      order by m.id, a.posted_at desc
    )
    select last.id::text as id, d.text, d.preview_title, extract(epoch from d.posted_at)::float8 as at
    from last join deal_posts d on d.id = last.again_id
  `)) as unknown as { id: string; text: string; preview_title: string | null; at: number }[];
  return new Map(rows.map((r) => [Number(r.id), { text: r.text, previewTitle: r.preview_title, at: new Date(r.at * 1000) }]));
}

/** Buscador de cada tienda, con pausa entre búsquedas. Si una tienda falla o lo prohíbe, no se insiste en esta pasada. */
function storeSearch(ctx: AdapterContext, gapMs: number) {
  const off = new Set<string>();
  const seen = new Map<string, SearchResult[]>();
  let last = 0;
  return async (where: "falabella" | "hites", title: string): Promise<SearchResult[]> => {
    const q = title.slice(0, 80);
    const key = `${where}|${q.toLowerCase()}`;
    const known = seen.get(key);
    if (known) return known;
    const source = where === "falabella" ? falabellaSearch : adapterById("hites");
    if (off.has(where) || !source?.search) return [];
    try {
      if (!(await robotsAllow(new URL(source.searchUrl(q))))) throw new Error("robots.txt");
      const wait = last + gapMs - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      last = Date.now();
      const results = await source.search(q, ctx);
      seen.set(key, results);
      return results;
    } catch {
      off.add(where);
      return [];
    }
  };
}
