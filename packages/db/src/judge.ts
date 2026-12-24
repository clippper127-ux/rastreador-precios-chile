import {
  bestPriceWithCard,
  dealCard,
  detectStore,
  judge,
  mentionWords,
  parseListingUrl,
  parseQuery,
  sameOffer,
  titleFromUrl,
  type Judgement,
  type OtherOffer,
  type SearchResult,
  type StoreCoupon,
} from "@rastreador/core";
import { and, desc, eq, gte, inArray, isNotNull, isNull } from "drizzle-orm";
import type { Database } from "./client";
import { findInFalabella } from "./falabella";
import * as schema from "./schema";
import { channelMentions, seenInChannels, type Seen } from "./seen";
import { probeSite } from "./sites";
import { searchServerStores, searchSoloTodo, storeFetch } from "./store-search";
import { resolveLink } from "./telegram";

/* "¿Conviene?": reúne el precio, las otras tiendas y el historial de los canales de la persona. */

export interface Judged extends Judgement {
  title?: string;
  store?: string;
  others: OtherOffer[];
  history?: Seen;
}

/** Cupones vigentes de los canales de la persona (últimos 3 días: duran poco), del más nuevo al más antiguo. */
export async function activeCoupons(db: Database, userId: string): Promise<StoreCoupon[]> {
  const c = schema.dealCoupons;
  const s = schema.dealSubscriptions;
  const rows = await db
    .select({ code: c.code, store: c.store, benefit: c.benefit, minPurchase: c.minPurchase })
    .from(c)
    .innerJoin(s, and(eq(s.channelId, c.channelId), eq(s.userId, userId), eq(s.enabled, true)))
    .where(and(isNotNull(c.store), isNull(c.expiredAt), gte(c.lastSeenAt, new Date(Date.now() - 3 * 86_400_000))))
    .orderBy(desc(c.lastSeenAt))
    .limit(80);
  return rows.map((r) => ({ ...r, store: r.store! }));
}

interface Subject {
  title?: string;
  price?: number;
  store?: string;
  url?: string;
}

/** Qué producto es y a qué precio: del texto, de lo que ya sabemos de ese link o de su página (si se deja leer). */
async function subjectOf(db: Database, input: { text: string; urls: string[]; price?: number; title?: string }): Promise<Subject> {
  const url = input.urls[0] ? await resolveLink(input.urls[0]) : undefined;
  const text = input.text.replace(/https?:\/\/\S+/g, " ").trim();
  const card = dealCard({ text: input.text, links: url ? [url] : [], store: detectStore(input.text, url ? [url] : []) });
  // "¿conviene?" más un link no trae el nombre: ahí manda la página.
  const said = input.title && input.title.length >= 4 ? input.title : text.length >= 25 ? card.title : undefined;
  const out: Subject = { title: said, price: input.price ?? (text.length >= 10 ? card.now : undefined), store: detectStore(input.text, url ? [url] : []), url };
  if (!url || (out.title && out.price)) return out;

  const parsed = parseListingUrl(url);
  if (parsed.ok) {
    out.store = parsed.storeName;
    const l = await db.query.listings.findFirst({ where: eq(schema.listings.url, parsed.url) });
    if (l && !l.title.startsWith("Pendiente")) out.title ??= l.title;
    const fresh = l?.lastCheckedAt && Date.now() - l.lastCheckedAt.getTime() < 12 * 3_600_000;
    if (l && fresh) out.price ??= bestPriceWithCard({ priceNormal: l.priceNormal ?? undefined, priceOffer: l.priceOffer ?? undefined, priceCard: l.priceCard ?? undefined }) ?? undefined;
    if (!out.price && parsed.storeId === "falabella") {
      const hit = await findInFalabella({ fetch: storeFetch }, { url: parsed.url, title: out.title ?? titleFromUrl(parsed.url) ?? "" }).catch(() => undefined);
      if (hit) {
        out.title = hit.title;
        out.price = bestPriceWithCard(hit) ?? undefined;
      }
    }
  }
  if ((!out.title || !out.price) && (!parsed.ok || parsed.mode === "server")) {
    const page = await probeSite(url).catch(() => undefined);
    if (page?.ok) {
      out.title ??= page.snapshot.title;
      out.price ??= bestPriceWithCard(page.snapshot) ?? undefined;
      out.store ??= page.name;
    }
  }
  out.title ??= titleFromUrl(url) ?? card.title;
  return out;
}

export async function judgeDeal(db: Database, userId: string, input: { text: string; urls: string[]; price?: number; title?: string }): Promise<Judged> {
  const subject = await subjectOf(db, input);
  if (!subject.title) return { level: "nose", headline: "No pude leer qué producto es. Escríbeme el nombre y el precio, por ejemplo: ¿conviene la freidora Oster 5 L a 34.990?", others: [] };
  const title = subject.title;
  // Para buscar basta el comienzo del nombre: los títulos largos no calzan en los buscadores.
  const q = parseQuery(title.split(/\s+/).slice(0, 8).join(" "));
  const subs = await db.select({ id: schema.dealSubscriptions.channelId }).from(schema.dealSubscriptions).where(and(eq(schema.dealSubscriptions.userId, userId), eq(schema.dealSubscriptions.enabled, true)));
  const words = mentionWords(q).slice(0, 3);
  const [stores, solotodo, mentions] = await Promise.all([
    searchServerStores(db, q).catch(() => []),
    searchSoloTodo(db, q).catch(() => undefined),
    channelMentions(db, subs.map((s) => s.id), words).catch(() => []),
  ]);
  const found = [...stores.flatMap((s) => s.results), ...(solotodo?.results ?? [])];
  const names = await storeNames(db, found, stores);
  const parsed = subject.url ? parseListingUrl(subject.url) : undefined;
  const self = parsed?.ok ? parsed.url : subject.url;
  const best = new Map<string, OtherOffer>();
  let here: number | undefined;
  for (const r of found) {
    const price = bestPriceWithCard(r);
    if (!price || r.stockStatus === "out_of_stock" || !sameOffer({ title }, { title: r.title, brand: r.brand })) continue;
    if (r.url === self) {
      here = price;
      continue;
    }
    const store = names.get(r.storeId) ?? r.storeId;
    if (!best.has(store) || best.get(store)!.price > price) best.set(store, { store, price, url: r.url });
  }
  const history = (await seenInChannels(db, mentions, [{ key: "x", titles: [title] }]).catch(() => ({}) as Record<string, Seen>)).x;
  const others = [...best.values()].sort((a, b) => a.price - b.price);
  return { ...judge({ price: subject.price ?? here, others, history }), title, store: subject.store, others, history };
}

async function storeNames(db: Database, found: SearchResult[], stores: { storeId: string; storeName: string }[]): Promise<Map<string, string>> {
  const names = new Map(stores.map((s) => [s.storeId, s.storeName]));
  const missing = [...new Set(found.map((r) => r.storeId))].filter((id) => !names.has(id));
  if (missing.length) for (const s of await db.select({ id: schema.stores.id, name: schema.stores.name }).from(schema.stores).where(inArray(schema.stores.id, missing))) names.set(s.id, s.name);
  return names;
}
