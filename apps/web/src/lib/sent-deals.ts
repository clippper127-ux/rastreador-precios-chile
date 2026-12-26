import "server-only";
import { dealCard, detectStore, extractCoupons, pickToTeach } from "@rastreador/core";
import { schema } from "@rastreador/db";
import { buyLinks, originalMessageUrl, tasteOf } from "@rastreador/db/radar";
import { ENDED, SOLD_OUT } from "@rastreador/db/stock-check";
import { and, desc, eq, ilike, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { db } from "./db";

export const SENT_VIEWS = ["todas", "vivas", "sirven", "sigo"] as const;
export type SentView = (typeof SENT_VIEWS)[number];

export interface SentDeal {
  id: number;
  title: string;
  now?: number;
  before?: number;
  pct?: number;
  store?: string;
  /** Link para comprar, y si es de una tienda que la app puede seguir. */
  buyUrl?: string;
  trackUrl?: string;
  messageUrl?: string;
  channelTitle: string;
  coupons: string[];
  hot: boolean;
  /** Es de un producto que sigue (no una oferta destacada). */
  followed: boolean;
  why: string[];
  soldOut: boolean;
  /** La fuente la dio por terminada (también cuenta como `soldOut`). */
  ended: boolean;
  /** Lo último que se supo del precio de hoy (packages/db/src/live-deals.ts). `undefined`: no se pudo confirmar. */
  live?: { state: "in" | "up" | "out"; price: number | null; via: "canal" | "grupo" | "tienda" | "solotodo"; at: Date };
  vote: 1 | -1 | null;
  sentAt: Date;
}

const PAGE = 30;

/** Ofertas que el bot le mandó a esta persona, de la más nueva a la más antigua. */
export async function getSentDeals(userId: string, opts: { view?: SentView; q?: string; before?: Date } = {}) {
  const m = schema.dealMatches;
  const p = schema.dealPosts;
  const c = schema.dealChannels;
  const mine = and(eq(m.userId, userId), isNotNull(m.sentAt));
  const followed = sql`cardinality(${m.productIds}) > 0`;
  // Confirmada hace poco: más viejo que esto ya no dice si sigue viva.
  const alive = sql`${p.liveState} = 'in' and ${p.liveAt} > now() - interval '3 days' and not (${ENDED} = any(${p.flags}))`;
  // % y _ son comodines de SQL: se buscan tal cual.
  const like = opts.q ? `%${opts.q.replace(/[\\%_]/g, "\\$&")}%` : undefined;

  const found = db()
    .select({
      m: { vote: m.vote, hot: m.hot, reasons: m.reasons, sentAt: m.sentAt, followed: sql<boolean>`${followed}` },
      p: { id: p.id, externalId: p.externalId, text: p.text, previewTitle: p.previewTitle, links: p.links, storeLinks: p.storeLinks, discountPct: p.discountPct, flags: p.flags, liveState: p.liveState, livePrice: p.livePrice, liveVia: p.liveVia, liveUrl: p.liveUrl, liveAt: p.liveAt },
      c: { title: c.title, handle: c.handle, chatId: c.chatId },
    })
    .from(m)
    .innerJoin(p, eq(p.id, m.postId))
    .innerJoin(c, eq(c.id, p.channelId))
    .where(
      and(
        mine,
        opts.view === "vivas" ? alive : opts.view === "sirven" ? eq(m.vote, 1) : opts.view === "sigo" ? followed : undefined,
        like ? or(ilike(p.text, like), ilike(p.previewTitle, like), ilike(c.title, like)) : undefined,
        opts.before ? lt(m.sentAt, opts.before) : undefined,
      ),
    )
    .orderBy(desc(m.sentAt), desc(m.postId))
    .limit(PAGE + 1);
  const counted = db()
    .select({
      todas: sql<number>`count(*)::int`,
      vivas: sql<number>`count(*) filter (where ${alive})::int`,
      sirven: sql<number>`count(*) filter (where ${m.vote} = 1)::int`,
      sigo: sql<number>`count(*) filter (where ${followed})::int`,
    })
    .from(m)
    .innerJoin(p, eq(p.id, m.postId))
    .where(mine);
  const [rows, [counts]] = await Promise.all([found, counted]);

  const deals = rows.slice(0, PAGE).map(({ m, p, c }): SentDeal => {
    const stores = p.storeLinks as { url: string; storeName: string }[];
    const store = stores[0]?.storeName ?? detectStore(p.text, p.links) ?? undefined;
    const card = dealCard({ text: p.text, previewTitle: p.previewTitle, links: [...stores.map((l) => l.url), ...p.links], store });
    const bare = p.text.replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim();
    const reasons = m.hot ? (m.reasons[0] ?? "").replace(/^🔥\s*Oferta destacada:\s*/, "").split(" · ") : m.reasons;
    return {
      id: p.id,
      title: card.title || bare.slice(0, 110) || "Oferta",
      now: card.now,
      before: card.before,
      pct: card.pct ?? (card.now ? undefined : (p.discountPct ?? undefined)),
      // El botón nombra el sitio que se abre: lo de Sodimac y Tottus se encuentra en Falabella.
      store: p.liveUrl && /^https:\/\/(www\.)?falabella\.com\//.test(p.liveUrl) ? "Falabella" : store,
      // Mejor el link directo que se encontró en la tienda que el del canal (suele pasar por una página intermedia).
      buyUrl: p.liveUrl ?? stores[0]?.url ?? buyLinks(p.links, [])[0],
      trackUrl: p.liveUrl ?? stores[0]?.url,
      messageUrl: originalMessageUrl(c, p.externalId),
      channelTitle: c.title ?? c.handle ?? "Telegram",
      coupons: extractCoupons(p.text).map((k) => k.code),
      hot: m.hot,
      followed: m.followed,
      // El descuento ya se ve junto al precio.
      why: [...new Set(reasons)].filter((r) => r && !/^(−\d+%|baja de precio)/.test(r)),
      soldOut: p.liveState === "out" || p.flags.includes(SOLD_OUT),
      ended: p.flags.includes(ENDED),
      live: p.liveState && p.liveVia && p.liveAt ? { state: p.liveState, price: p.livePrice, via: p.liveVia, at: p.liveAt } : undefined,
      vote: m.vote === 1 || m.vote === -1 ? m.vote : null,
      sentAt: m.sentAt!,
    };
  });
  return { deals, counts: counts ?? { todas: 0, vivas: 0, sirven: 0, sigo: 0 }, next: rows.length > PAGE ? deals.at(-1)!.sentAt : undefined };
}

/** Una oferta para votar rápido: solo lo que hace falta para decidir. */
export interface TeachDeal {
  id: number;
  title: string;
  now?: number;
  before?: number;
  pct?: number;
  store?: string;
}

/** Hasta 20 ofertas enviadas y sin voto, elegidas para aprender lo más posible (ver `pickToTeach`). */
export async function getTeachDeck(userId: string): Promise<TeachDeal[]> {
  const m = schema.dealMatches;
  const p = schema.dealPosts;
  const [rows, taste, profile] = await Promise.all([
    db()
      .select({ id: p.id, text: p.text, previewTitle: p.previewTitle, links: p.links, storeLinks: p.storeLinks, discountPct: p.discountPct })
      .from(m)
      .innerJoin(p, eq(p.id, m.postId))
      .where(and(eq(m.userId, userId), isNotNull(m.sentAt), isNull(m.vote)))
      .orderBy(desc(m.sentAt))
      .limit(200),
    tasteOf(db(), userId, []),
    db().query.profiles.findFirst({ where: eq(schema.profiles.id, userId), columns: { radarCatsExclude: true } }),
  ]);
  const deals = rows.flatMap((r) => {
    const stores = r.storeLinks as { url: string; storeName: string }[];
    const store = stores[0]?.storeName ?? detectStore(r.text, r.links) ?? undefined;
    const card = dealCard({ text: r.text, previewTitle: r.previewTitle, links: [...stores.map((l) => l.url), ...r.links], store });
    // Sin nombre o sin precio es conversación: votar eso no enseña nada.
    if (!card.title || (card.now == null && r.discountPct == null)) return [];
    return [{ text: r.text, deal: { id: r.id, title: card.title, now: card.now, before: card.before, pct: card.pct ?? (card.now ? undefined : (r.discountPct ?? undefined)), store } }];
  });
  return pickToTeach(deals, taste, { skipCats: profile?.radarCatsExclude }).map((d) => d.deal);
}
