import {
  analyzeDealText,
  blockedByFilters,
  buildTaste,
  couponLooksDead,
  detectStore,
  CARD_TIERS,
  CARD_TYPES,
  cardNetwork,
  type CardTier,
  type CardType,
  findBins,
  extractCoupons,
  channelHandle,
  chatBuzz,
  linkAsksByPost,
  suspiciousDiscount,
  dealCard,
  dealFingerprint,
  dealId,
  binVerdict,
  CROWD_FORWARDS,
  historyEntries,
  WAVE_SAVING,
  WAVE_MINUTES,
  WAVE_MIN,
  findWaves,
  DEAL_CATEGORY_IDS,
  DEAL_CATEGORIES,
  dealCategories,
  blockedWord,
  isChannelAd,
  matchesRequest,
  ownHistoryLine,
  soldOutHeader,
  CROWD_MIN,
  CROWD_REACTIONS,
  CROWD_REPLIES,
  FRESH_MIN,
  HOT_LEVELS,
  historyCheck,
  hotGate,
  hotScore,
  isGeneric,
  isPriceGlitch,
  isRepeatDeal,
  formatCLP,
  isOdum,
  matchDeal,
  ODUM,
  parseChannelPage,
  forumBins,
  forumDeals,
  parseForumFeed,
  parseForumReplies,
  parseForumTopic,
  postUrl,
  storeLinks,
  tasteScore,
  type DealId,
  type ForumBin,
  type ForumReply,
  type ForumTopic,
  type Interest,
  type RawPost,
  type Taste,
  storeHref,
} from "@rastreador/core";
import { and, desc, eq, gt, gte, inArray, isNotNull, isNull, like, lt, or, sql } from "drizzle-orm";
import type { Transport } from "./alerts";
import type { Database } from "./client";
import { cheaperElsewhere } from "./market";
import * as schema from "./schema";
import { checkDealStock, ENDED, SOLD_OUT, stockLine, type DealStock } from "./stock-check";
import { cardColumns, ownHistory, savePrices } from "./prices";
import { requestText } from "./requests";
import { resolveLink } from "./telegram";
import { takeRateLimit } from "./rate-limit";

/*
 * Radar de ofertas de Telegram:
 * - canales públicos: se leen desde su vista web pública (https://t.me/s/<canal>), sin cuenta;
 * - grupos: el bot recibe los mensajes si lo agregas y activas /radar (ver telegram.ts).
 * Se guardan los mensajes, se cruzan con lo que sigue cada usuario y sus palabras clave, y se avisa.
 */

const UA = process.env.WORKER_USER_AGENT || "RastreadorPreciosPersonal/0.1 (uso personal; seguimiento de precios)";

export async function fetchChannelPage(handle: string): Promise<{ title?: string; posts: RawPost[] }> {
  const res = await fetch(`https://t.me/s/${handle}`, {
    headers: { "user-agent": UA, "accept-language": "es-CL,es;q=0.9" },
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
  });
  // Si el canal no existe o no es público, t.me redirige a la página del canal (sin vista web).
  if (res.status !== 200) throw new Error(res.status >= 300 && res.status < 400 ? "no_publico" : `HTTP ${res.status}`);
  return parseChannelPage(await res.text(), handle);
}

/** Cada cuánto se mira Odum y cuántos temas nuevos se abren por vez: es un foro chico, se lee con calma. */
const ODUM_EVERY_MS = 10 * 60_000;
const ODUM_TOPICS = 5;

async function odumPage(url: string): Promise<string> {
  const res = await fetch(url, { headers: { "user-agent": UA, "accept-language": "es-CL,es;q=0.9" }, signal: AbortSignal.timeout(12_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

/**
 * Temas nuevos de Odum (número mayor que el último leído) con su primer mensaje. Los temas antiguos que alguien
 * responde vuelven al canal RSS con su número de siempre, así que no se repiten.
 * `newest`: los más recientes (al agregarlo); si no, los más antiguos primero, para no saltarse ninguno.
 */
export async function fetchOdum(lastPostId: number, opts: { newest?: boolean; page?: (url: string) => Promise<string>; waitMs?: number } = {}): Promise<{ posts: RawPost[]; lastId: number; live: number[]; bins?: ForumTopic }> {
  const page = opts.page ?? odumPage;
  const wait = () => new Promise((r) => setTimeout(r, opts.waitMs ?? 1_000));
  const topics = new Map<number, ForumTopic>();
  const live: number[] = [];
  let bins: ForumTopic | undefined;
  for (const feed of ODUM.feeds)
    for (const t of parseForumFeed(await page(feed))) {
      live.push(t.id);
      if (t.id === ODUM.binsTopic) bins = t;
      else if (t.id > lastPostId) topics.set(t.id, t);
    }
  const sorted = [...topics.values()].sort((a, b) => a.id - b.id);
  const list = opts.newest ? sorted.slice(-ODUM_TOPICS) : sorted.slice(0, ODUM_TOPICS);
  const posts: RawPost[] = [];
  for (const t of list) {
    await wait();
    const post = await page(t.url).then((html) => parseForumTopic(html, t), () => null);
    // Si el tema no se puede abrir, queda al menos el título (suele traer el precio) y no se reintenta.
    posts.push(post ?? { id: t.id, postedAt: new Date(), text: t.title, links: [] });
  }
  return { posts, lastId: Math.max(lastPostId, ...list.map((t) => t.id)), live, ...(bins && { bins }) };
}

/** Temas que Odum movió a sus secciones de vencidos (los 40 de cada una con actividad más reciente: varias semanas). */
export async function fetchOdumEnded(page: (url: string) => Promise<string> = odumPage): Promise<number[]> {
  const ids = new Set<number>();
  for (const feed of ODUM.endedFeeds) for (const t of parseForumFeed(await page(feed))) ids.add(t.id);
  return [...ids];
}

/**
 * Marca como terminados los temas guardados que Odum movió a vencidos, y los cupones que vinieron de ellos. Si un tema
 * vuelve a las secciones de ofertas (hay descuentos que se repiten), se quita la marca. No baja nada si no hay cambios.
 */
export async function markOdumEnded(db: Database, ended: number[], live: number[] = []): Promise<{ ended: number; back: number }> {
  const d = schema.dealPosts;
  const k = schema.dealCoupons;
  const back = live.filter((id) => !ended.includes(id));
  const gone = ended.length
    ? await db
        .update(d)
        .set({ flags: sql`array_remove(${d.flags}, ${SOLD_OUT}) || array[${SOLD_OUT}, ${ENDED}]::text[]` })
        .where(and(eq(d.channelId, ODUM.id), inArray(d.externalId, ended), sql`not (${ENDED} = any(${d.flags}))`))
        .returning({ id: d.id })
    : [];
  // Si el mismo código se publicó después en otro mensaje, el cupón apunta a ese y no se toca.
  if (gone.length)
    await db
      .update(k)
      .set({ expiredAt: new Date(), expiredReason: "odum" })
      .where(and(inArray(k.postId, gone.map((r) => r.id)), isNull(k.expiredAt)));
  const again = back.length
    ? await db
        .update(d)
        .set({ flags: sql`array_remove(array_remove(${d.flags}, ${SOLD_OUT}), ${ENDED})` })
        .where(and(eq(d.channelId, ODUM.id), inArray(d.externalId, back), sql`${ENDED} = any(${d.flags})`))
        .returning({ id: d.id })
    : [];
  if (again.length)
    await db
      .update(k)
      .set({ expiredAt: null, expiredReason: null })
      .where(and(inArray(k.postId, again.map((r) => r.id)), eq(k.expiredReason, "odum")));
  return { ended: gone.length, back: again.length };
}

/** Respuestas del tema de los 6 dígitos posteriores a `last`: la última página y, si hace falta, hasta 2 anteriores. */
export async function fetchOdumReplies(topicUrl: string, last: number, opts: { page?: (url: string) => Promise<string>; waitMs?: number } = {}): Promise<ForumReply[]> {
  const page = opts.page ?? odumPage;
  const base = topicUrl.replace(/\/?$/, "/");
  const latest = parseForumReplies(await page(`${base}latest`));
  if (!latest.replies.length) throw new Error("tema sin respuestas legibles");
  let replies = latest.replies;
  // La primera vez se abre también la anterior: la última puede tener una o dos respuestas.
  for (let n = latest.page - 1; n >= 1 && n >= latest.page - (last ? 2 : 1) && replies[0]!.id > last; n--) {
    await new Promise((r) => setTimeout(r, opts.waitMs ?? 1_000));
    replies = [...parseForumReplies(await page(`${base}page-${n}`)).replies, ...replies];
  }
  return replies;
}

/** Ofertas y cupones nuevos publicados en las respuestas de un tema largo. */
export async function fetchOdumThread(thread: OdumThread, last: number, opts: { page?: (url: string) => Promise<string>; waitMs?: number } = {}): Promise<{ posts: RawPost[]; lastId: number }> {
  const replies = (await fetchOdumReplies(thread.url, last, opts)).filter((r) => r.id > last);
  return { posts: forumDeals(replies, thread.kind), lastId: Math.max(last, ...replies.map((r) => r.id)) };
}
type OdumThread = (typeof ODUM.threads)[number];
const ODUM_IDS = [ODUM.id, ...ODUM.threads.map((t) => t.id)];

const ODUM_BINS = "odum_bins";

/** Si alguien respondió en el tema de los 6 dígitos desde la última vez, guarda los números nuevos. */
async function readOdumBins(db: Database, topic: ForumTopic): Promise<number> {
  const s = schema.botState;
  const [state] = await db.select().from(s).where(eq(s.id, ODUM_BINS)).limit(1);
  if (state && topic.at && topic.at <= state.updatedAt) return 0;
  const last = state?.lastUpdateId ?? 0;
  const replies = await fetchOdumReplies(topic.url, last);
  const n = await saveForumBins(db, forumBins(replies, last));
  const next = { lastUpdateId: Math.max(last, ...replies.map((r) => r.id)), updatedAt: topic.at ?? new Date() };
  await db.insert(s).values({ id: ODUM_BINS, ...next }).onConflictDoUpdate({ target: s.id, set: next });
  return n;
}

/** Guarda números del foro. Quedan fijos para quienes siguen Odum; no se pisa el banco ni el tipo ya anotados. */
export async function saveForumBins(db: Database, bins: ForumBin[]): Promise<number> {
  if (!bins.length) return 0;
  const b = schema.dealBins;
  const ds = schema.dealSubscriptions;
  const people = await db.select({ id: ds.userId }).from(ds).where(and(eq(ds.channelId, ODUM.id), eq(ds.enabled, true)));
  for (const x of bins)
    await db
      .insert(b)
      .values({ bin: x.bin, bank: x.bank ?? null, cardType: x.type ?? null, cardTier: x.tier ?? null, addedBy: people.map((p) => p.id), channelId: ODUM.id, firstSeenAt: x.at, lastSeenAt: x.at })
      .onConflictDoUpdate({
        target: [b.bin, b.storeKey],
        set: {
          bank: sql`coalesce(${b.bank}, excluded.bank)`,
          cardType: sql`coalesce(${b.cardType}, excluded.card_type)`,
          cardTier: sql`coalesce(${b.cardTier}, excluded.card_tier)`,
          addedBy: sql`array(select distinct x from unnest(${b.addedBy} || excluded.added_by) x)`,
          // Lo compartieron de nuevo: vale la fecha y el origen más recientes.
          lastSeenAt: sql`greatest(${b.lastSeenAt}, excluded.last_seen_at)`,
          channelId: sql`case when excluded.last_seen_at > ${b.lastSeenAt} then excluded.channel_id else ${b.channelId} end`,
          postId: sql`case when excluded.last_seen_at > ${b.lastSeenAt} then null else ${b.postId} end`,
        },
      });
  return bins.length;
}

async function subscribeOdum(db: Database, userId: string): Promise<{ ok: true; title: string } | { error: string }> {
  const known = await db.query.dealChannels.findFirst({ where: eq(schema.dealChannels.id, ODUM.id) });
  if (!known) {
    let first: Awaited<ReturnType<typeof fetchOdum>>;
    try {
      first = await fetchOdum(0, { newest: true });
    } catch {
      return { error: "Odum no respondió. Intenta de nuevo." };
    }
    await db
      .insert(schema.dealChannels)
      .values({ id: ODUM.id, kind: "channel", handle: ODUM.handle, title: ODUM.title, lastPostId: first.lastId, lastCheckedAt: new Date() })
      .onConflictDoNothing();
    await storePosts(db, ODUM.id, first.posts);
  }
  // Los temas largos parten de cero: la primera pasada del Radar trae lo de la última página.
  await db
    .insert(schema.dealChannels)
    .values(ODUM.threads.map((t) => ({ id: t.id, kind: "channel" as const, handle: t.handle, title: t.title })))
    .onConflictDoNothing();
  await db
    .insert(schema.dealSubscriptions)
    .values(ODUM_IDS.map((channelId) => ({ userId, channelId })))
    .onConflictDoUpdate({ target: [schema.dealSubscriptions.userId, schema.dealSubscriptions.channelId], set: { enabled: true } });
  return { ok: true, title: ODUM.title };
}

/** Suscribe al usuario a un canal público (verifica que tenga vista web pública) o al foro Odum. */
export async function subscribeChannel(db: Database, userId: string, input: string): Promise<{ ok: true; title: string } | { error: string }> {
  if (isOdum(input)) return subscribeOdum(db, userId);
  const handle = channelHandle(input);
  if (!handle) return { error: "Escribe el canal como @nombre o t.me/nombre." };
  let page: Awaited<ReturnType<typeof fetchChannelPage>>;
  try {
    page = await fetchChannelPage(handle);
  } catch (err) {
    return {
      error:
        (err as Error).message === "no_publico"
          ? "Ese canal no es público o no existe. Para grupos privados, agrega el bot al grupo y escribe /radar."
          : "Telegram no respondió. Intenta de nuevo.",
    };
  }
  if (!page.posts.length && !page.title) return { error: "Ese canal no muestra mensajes públicos." };
  const id = `c:${handle}`;
  const lastPostId = Math.max(0, ...page.posts.map((p) => p.id));
  await db
    .insert(schema.dealChannels)
    .values({ id, kind: "channel", handle, title: page.title ?? `@${handle}`, lastPostId: 0 })
    .onConflictDoUpdate({ target: schema.dealChannels.id, set: { title: page.title ?? `@${handle}` } });
  await db
    .insert(schema.dealSubscriptions)
    .values({ userId, channelId: id })
    .onConflictDoUpdate({ target: [schema.dealSubscriptions.userId, schema.dealSubscriptions.channelId], set: { enabled: true } });
  // Guarda los mensajes recientes para que el usuario vea el canal de inmediato (no se avisan: son anteriores).
  await storePosts(db, id, page.posts);
  await db.update(schema.dealChannels).set({ lastPostId, lastCheckedAt: new Date() }).where(eq(schema.dealChannels.id, id));
  return { ok: true, title: page.title ?? `@${handle}` };
}

/** Guarda mensajes nuevos (resuelve links acortados, detecta tiendas, precios y señales). Devuelve los ids insertados. */
/** Links para comprar: sin imágenes, buscadores ni Telegram; abre los de afiliados (?dl=, ?url=). Máx. 5. */
export function buyLinks(resolved: string[], raw: string[]): string[] {
  const out: string[] = [];
  for (let u of [...resolved, ...raw]) {
    if (!/^https?:\/\//i.test(u)) continue;
    try {
      const url = new URL(u);
      const inner = ["dl", "url", "u", "to", "redirect"].map((k) => url.searchParams.get(k)).find((v) => v && /^https?:\/\//i.test(v));
      if (inner) u = inner;
      const h = new URL(u);
      const host = h.hostname.toLowerCase();
      if (/^(www\.)?(t\.me|telegram\.me)$|(^|\.)google\.[a-z.]+$/.test(host)) continue;
      if (isImageUrl(h) || /\/(files|arquivos)\//.test(h.pathname)) continue;
    } catch {
      continue;
    }
    if (!out.includes(u)) out.push(u);
  }
  return out.slice(0, 5);
}

/** Imagen (no ficha para comprar): extensión de imagen, CDN o redimensionador ("img2.…/rs:fit:800:800/f:jpg/…"). */
function isImageUrl(h: URL): boolean {
  const host = h.hostname.toLowerCase();
  return (
    /\.(jpe?g|png|gif|webp|avif|svg|mp4)$/i.test(h.pathname) ||
    /(^|\.)(cdn\d*|img\d*|images?\d*|static|assets)\b|vtexassets|cdn\.shopify|cloudfront|mlstatic/.test(host) ||
    /^media\.(falabella|sodimac|tottus)\./.test(host) ||
    /\/(rs|resize):[a-z]+:\d+/i.test(h.pathname)
  );
}

/** Primera imagen https entre los links del mensaje (sirve de foto para el aviso). */
export function imageLink(urls: string[]): string | undefined {
  for (const u of urls) {
    try {
      const h = new URL(u);
      if (h.protocol === "https:" && isImageUrl(h) && !/\.(svg|mp4)$/i.test(h.pathname)) return u;
    } catch {
      /* link inválido */
    }
  }
  return undefined;
}

export async function storePosts(db: Database, channelId: string, posts: RawPost[]): Promise<number[]> {
  const inserted: number[] = [];
  const priced: Parameters<typeof savePrices>[1] = [];
  // Links resueltos de a 8 mensajes en paralelo (con cientos de mensajes nuevos, de a uno era muy lento).
  const resolvedAll: string[][] = [];
  for (let i = 0; i < posts.length; i += 8) {
    resolvedAll.push(
      ...(await Promise.all(
        // Máx. 2 links por mensaje (acortadores/afiliados → ficha de la tienda); solo links útiles, no imágenes.
        posts.slice(i, i + 8).map((p) => Promise.all(buyLinks(p.links, []).slice(0, 2).map((l) => resolveLink(l)))),
      )),
    );
  }
  for (const [idx, p] of posts.entries()) {
    const resolved = resolvedAll[idx] ?? [];
    const links = storeLinks([...resolved, ...p.links]);
    const a = analyzeDealText(p.text);
    const buy = buyLinks(resolved, p.links);
    const card = { text: p.text, previewTitle: p.previewTitle ?? null, links: buy, storeLinks: links, postedAt: p.postedAt };
    const rows = await db
      .insert(schema.dealPosts)
      .values({
        ...cardColumns(card),
        badReactions: p.badReactions ?? 0,
        views: p.views ?? 0,
        forwards: p.forwards ?? 0,
        channelId,
        externalId: p.id,
        postedAt: p.postedAt,
        text: p.text,
        storeLinks: links,
        prices: a.prices,
        discountPct: a.discountPct ?? null,
        flags: a.flags,
        reactions: p.reactions ?? 0,
        replies: p.replies ?? 0,
        links: buy,
        fingerprint: dealFingerprint(p.text, links.map((l) => l.url)),
        replyTo: p.replyTo ?? null,
        privateFrom: p.privateFrom ?? null,
        photo: p.photo ?? imageLink(p.links) ?? null,
        previewTitle: p.previewTitle ?? null,
      })
      .onConflictDoNothing()
      .returning({ id: schema.dealPosts.id });
    if (rows[0]) {
      inserted.push(rows[0].id);
      await saveCoupons(db, rows[0].id, channelId, p.text, buy, p.postedAt);
      await saveBinVerdict(db, channelId, p).catch(() => false);
      if (a.prices.length) priced.push(card);
    }
  }
  // El historial es un extra: si falla, los mensajes ya quedaron guardados.
  await savePrices(db, priced).catch((err: Error) => console.warn("Historial de precios:", err.message.slice(0, 160)));
  return inserted;
}

/** Lee los canales públicos con al menos un suscriptor activo. Una request por canal, 1,5 s entre canales. */
export async function pollPublicChannels(db: Database): Promise<{ channels: number; newPosts: number; errors: number }> {
  const channels = await db
    .selectDistinct({ channel: schema.dealChannels })
    .from(schema.dealChannels)
    .innerJoin(schema.dealSubscriptions, eq(schema.dealSubscriptions.channelId, schema.dealChannels.id))
    .innerJoin(schema.profiles, eq(schema.profiles.id, schema.dealSubscriptions.userId))
    .where(
      and(
        eq(schema.dealChannels.kind, "channel"),
        or(
          sql`${schema.dealChannels.id} like 'c:%'`,
          and(inArray(schema.dealChannels.id, ODUM_IDS), or(isNull(schema.dealChannels.lastCheckedAt), lt(schema.dealChannels.lastCheckedAt, new Date(Date.now() - ODUM_EVERY_MS)))),
        ),
        eq(schema.dealSubscriptions.enabled, true),
        eq(schema.profiles.pauseRadar, false),
      ),
    );

  let newPosts = 0;
  let errors = 0;
  for (const [i, { channel }] of channels.entries()) {
    if (i > 0) await new Promise((r) => setTimeout(r, 1500));
    try {
      const thread = ODUM.threads.find((t) => t.id === channel.id);
      const page: { title?: string; posts: RawPost[]; bins?: ForumTopic; lastId?: number; live?: number[] } = thread
        ? await fetchOdumThread(thread, channel.lastPostId)
        : channel.id === ODUM.id
          ? await fetchOdum(channel.lastPostId)
          : await fetchChannelPage(channel.handle!);
      // La última página de un tema puede tener meses: de la primera lectura solo sirven las ofertas recientes.
      const since = thread && !channel.lastPostId ? Date.now() - 21 * 86_400_000 : 0;
      const fresh = page.posts.filter((p) => p.id > channel.lastPostId && p.postedAt.getTime() > since);
      const ids = await storePosts(db, channel.id, fresh);
      newPosts += ids.length;
      // Primera lectura de un tema: son mensajes anteriores, se guardan sin avisar.
      if (!thread || channel.lastPostId > 0) await matchPosts(db, ids);
      // Si falla, no se anota como leído y se reintenta en la próxima vuelta; las ofertas ya quedaron guardadas.
      if (page.bins) await readOdumBins(db, page.bins).catch((err: Error) => console.warn("Dígitos de Odum:", err.message.slice(0, 160)));
      // Un extra: si las secciones de vencidos no responden, se vuelve a mirar en 10 minutos.
      if (page.live) await fetchOdumEnded().then((ended) => markOdumEnded(db, ended, page.live)).catch((err: Error) => console.warn("Vencidos de Odum:", err.message.slice(0, 160)));
      await db
        .update(schema.dealChannels)
        .set({
          lastPostId: Math.max(channel.lastPostId, page.lastId ?? 0, ...page.posts.map((p) => p.id)),
          lastCheckedAt: new Date(),
          lastError: null,
          ...(page.title && { title: page.title }),
        })
        .where(eq(schema.dealChannels.id, channel.id));
    } catch (err) {
      errors++;
      await db
        .update(schema.dealChannels)
        .set({ lastCheckedAt: new Date(), lastError: (err as Error).message.slice(0, 200) })
        .where(eq(schema.dealChannels.id, channel.id));
    }
  }
  return { channels: channels.length, newPosts, errors };
}

export type Filters = { include: string[]; exclude: string[]; blockWords: string[]; always: string[] };

export function filtersOf(p: Pick<typeof schema.profiles.$inferSelect, "radarCatsInclude" | "radarCatsExclude" | "radarBlockWords" | "radarCatsAlways"> | null | undefined): Filters {
  return { include: p?.radarCatsInclude ?? [], exclude: p?.radarCatsExclude ?? [], blockWords: p?.radarBlockWords ?? [], always: p?.radarCatsAlways ?? [] };
}

async function interestsOf(db: Database, userId: string): Promise<Interest[]> {
  const rows = await db.execute<{ product_id: string; name: string; urls: string[] | null }>(sql`
    select p.id as product_id, p.canonical_name as name, json_agg(l.url) filter (where l.url is not null) as urls
    from watches w
    join products p on p.id = w.product_id
    left join watch_listings wl on wl.watch_id = w.id and wl.enabled
    left join listings l on l.id = wl.listing_id
    where w.user_id = ${userId} and w.active
    group by p.id, p.canonical_name`);
  return rows.map((r) => ({ productId: r.product_id, name: r.name.replace(/^Pendiente:\s*/, ""), listingUrls: r.urls ?? [] }));
}

/** El mismo producto no se avisa de nuevo durante estos días (salvo que baje de precio). */
const REPEAT_DAYS = 7;
/** Avisos al día que son solo "error de precio" (no algo que sigue ni sus palabras). */
const PRICE_ERRORS_PER_DAY = 5;
const PRICE_ERROR = "Posible error de precio";
const FORWARDED = "Reenviado de";
const WAVE = "Tanda de";
/** Reenviados que llegan de a uno por hora; los demás van juntos en un resumen, para no perder ninguno ni llenar el chat. */
const FORWARDS_PER_HOUR = 8;
const FORWARDS_PER_DIGEST = 12;

/** Un reenviado que sirve para comprar: trae link, precio, descuento o cupón (no un saludo). */
const isForwardedDeal = (p: Pick<typeof schema.dealPosts.$inferSelect, "text" | "links" | "storeLinks" | "prices" | "discountPct">) =>
  p.links.length > 0 || (p.storeLinks as unknown[]).length > 0 || p.prices.length > 0 || p.discountPct != null || extractCoupons(p.text).length > 0;

const idOf = (p: Pick<typeof schema.dealPosts.$inferSelect, "text" | "previewTitle" | "storeLinks" | "links" | "prices">): DealId =>
  dealId({ ...p, storeLinks: p.storeLinks as { url: string }[] });

/** Ofertas avisadas a la persona en los últimos días, para no repetirlas. */
async function recentlyNotified(db: Database, userId: string): Promise<DealId[]> {
  const rows = await db
    .select({ text: schema.dealPosts.text, previewTitle: schema.dealPosts.previewTitle, storeLinks: schema.dealPosts.storeLinks, links: schema.dealPosts.links, prices: schema.dealPosts.prices })
    .from(schema.dealMatches)
    .innerJoin(schema.dealPosts, eq(schema.dealPosts.id, schema.dealMatches.postId))
    .where(and(eq(schema.dealMatches.userId, userId), isNotNull(schema.dealMatches.notifiedAt), gte(schema.dealMatches.notifiedAt, new Date(Date.now() - REPEAT_DAYS * 86_400_000))))
    .orderBy(desc(schema.dealMatches.notifiedAt))
    .limit(300);
  return rows.map(idOf);
}

/** Gustos: 👍 / 👎 de los últimos 6 meses, lo que sigue y sus palabras. */
export async function tasteOf(db: Database, userId: string, keywords: string[]): Promise<Taste> {
  const votes = await db
    .select({ text: schema.dealPosts.text, vote: schema.dealMatches.vote })
    .from(schema.dealMatches)
    .innerJoin(schema.dealPosts, eq(schema.dealPosts.id, schema.dealMatches.postId))
    .where(and(eq(schema.dealMatches.userId, userId), isNotNull(schema.dealMatches.vote), gte(schema.dealMatches.createdAt, new Date(Date.now() - 180 * 86_400_000))))
    .orderBy(desc(schema.dealMatches.createdAt))
    .limit(300);
  return buildTaste(
    votes.map((v) => ({ text: v.text, vote: v.vote ?? 0 })),
    [...(await interestsOf(db, userId)).map((i) => i.name), ...keywords],
  );
}

/** Cruza mensajes nuevos con los suscriptores del canal (solo mensajes posteriores a la suscripción). */
export async function matchPosts(db: Database, postIds: number[]): Promise<number> {
  if (!postIds.length) return 0;
  const posts = await db.select().from(schema.dealPosts).where(inArray(schema.dealPosts.id, postIds));
  const cache = new Map<string, { interests: Interest[]; keywords: string[]; priceErrors: boolean; filters: Filters }>();
  let matched = 0;

  // Suscriptores una vez por canal (no por mensaje) y solo con lo que se usa.
  const pf = schema.profiles;
  const allSubs = await db
    .select({
      sub: { userId: schema.dealSubscriptions.userId, channelId: schema.dealSubscriptions.channelId, createdAt: schema.dealSubscriptions.createdAt },
      profile: {
        id: pf.id,
        pauseRadar: pf.pauseRadar,
        radarKeywords: pf.radarKeywords,
        radarPriceErrors: pf.radarPriceErrors,
        forwardAlerts: pf.forwardAlerts,
        radarCatsInclude: pf.radarCatsInclude,
        radarCatsExclude: pf.radarCatsExclude,
        radarBlockWords: pf.radarBlockWords,
        radarCatsAlways: pf.radarCatsAlways,
      },
    })
    .from(schema.dealSubscriptions)
    .leftJoin(pf, eq(pf.id, schema.dealSubscriptions.userId))
    .where(and(inArray(schema.dealSubscriptions.channelId, [...new Set(posts.map((p) => p.channelId))]), eq(schema.dealSubscriptions.enabled, true)));

  const wanted = await db.select().from(schema.dealRequests).where(inArray(schema.dealRequests.userId, [...new Set(allSubs.map((s) => s.sub.userId))]));

  for (const post of posts) {
    // "Inscripción a VIP Premium…": ni reenviado ni por palabra clave.
    if (isChannelAd(post.text, (post.storeLinks as unknown[]).length)) continue;
    for (const { sub, profile } of allSubs) {
      if (sub.channelId !== post.channelId) continue;
      if (post.postedAt < sub.createdAt || profile?.pauseRadar) continue;
      let ctx = cache.get(sub.userId);
      if (!ctx) {
        ctx = {
          interests: await interestsOf(db, sub.userId),
          keywords: profile?.radarKeywords ?? [],
          priceErrors: profile?.radarPriceErrors ?? true,
          filters: filtersOf(profile),
        };
        cache.set(sub.userId, ctx);
      }
      const m = matchDeal(
        { text: post.text, storeUrls: (post.storeLinks as { url: string }[]).map((l) => l.url), flags: post.flags as never },
        ctx.interests,
        ctx.keywords,
        {
          priceErrors: ctx.priceErrors,
          blocked: blockedByFilters(post.text, ctx.filters).blocked,
          // "Error de precio" solo si el mensaje trae precio, descuento o link (no una conversación).
          evidence: post.prices.length > 0 || post.discountPct != null || post.links.length > 0 || (post.storeLinks as unknown[]).length > 0,
        },
      );
      // Lo que pidió ("freidora bajo $40.000"): necesita un link para comprar y no estar agotado. Máx. 6 avisos al día por pedido.
      const asked: string[] = [];
      if ((post.links.length > 0 || (post.storeLinks as unknown[]).length > 0) && !post.flags.includes(SOLD_OUT))
        for (const q of wanted)
          if (q.userId === sub.userId && matchesRequest({ query: q.query, maxPrice: q.maxPrice ?? undefined }, { title: post.title, price: post.priceNow, store: post.store }))
            if (await takeRateLimit(db, `pedido:${q.id}`, 6, 86_400)) asked.push(`Pediste "${requestText(q)}"`);
      // Reenviado desde un grupo privado: se avisa siempre, sin mirar gustos, categorías ni topes (las palabras bloqueadas sí).
      const forwarded = post.privateFrom && profile?.forwardAlerts && isForwardedDeal(post) ? [`${FORWARDED} ${post.privateFrom}`] : [];
      if (!m && !asked.length && !forwarded.length) continue;
      const rows = await db
        .insert(schema.dealMatches)
        .values({ userId: sub.userId, postId: post.id, reasons: [...forwarded, ...asked, ...(m?.reasons ?? [])], productIds: m?.productIds ?? [] })
        .onConflictDoNothing()
        .returning({ postId: schema.dealMatches.postId });
      matched += rows.length;
    }
  }
  return matched;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Link al mensaje original: canal con @nombre, o t.me/c/... (supergrupos privados: lo abre quien es miembro). */
export function originalMessageUrl(channel: { handle: string | null; chatId: number | null }, externalId: number): string | undefined {
  if (channel.handle) return postUrl(channel.handle, externalId);
  const id = String(channel.chatId ?? "");
  return id.startsWith("-100") ? `https://t.me/c/${id.slice(4)}/${externalId}` : undefined;
}

export interface DealAlertInput {
  reasons: string[];
  hot: boolean;
  channelTitle: string | null;
  text: string;
  previewTitle?: string | null;
  links: string[];
  storeLinks: { url: string; storeName: string }[];
  prices: number[];
  discountPct: number | null;
  originalUrl?: string;
  /** Resultado de revisar el stock antes de avisar (HTML ya escapado). */
  stockLine?: string;
  /** Página del Radar en la app. */
  radarUrl?: string;
  /** Comparación con el historial propio (ownHistoryLine). */
  ownLine?: string;
}

/** Aviso corto: qué producto, a qué precio, dónde comprarlo y por qué te aviso. Devuelve HTML de Telegram y texto plano (correo). */
export function dealAlert(o: DealAlertInput): { html: string; plain: string } {
  const store = o.storeLinks[0]?.storeName ?? detectStore(o.text, o.links);
  const link = o.storeLinks[0]?.url ?? buyLinks(o.links, [])[0];
  const buy = link && storeHref(link);
  const card = dealCard({ text: o.text, previewTitle: o.previewTitle, links: [...o.storeLinks.map((l) => l.url), ...o.links], store });
  const coupons = extractCoupons(o.text);

  // Por qué te aviso: sin repetir el % que ya va en el precio.
  const [first = "", ...rest] = o.reasons;
  const why = (o.hot ? first.replace(/^🔥\s*Oferta destacada:\s*/, "").split(" · ") : rest)
    .map((r) => {
      if (/^−\d+%/.test(r) && /error/.test(r)) return "posible error de precio";
      // El descuento ya va en la línea del precio (y si no se ve en el mensaje, no se repite).
      if (/^(−\d+%|baja de precio)/.test(r)) return "";
      // 'dice "precio historico"': el historial ya va en su propia línea.
      return card.history?.length ? r.replace(/,?\s*"precio hist[oó]rico"/i, "").replace(/^dice\s*$/, "") : r;
    })
    .filter(Boolean);

  const price = card.now
    ? `💰 <b>${formatCLP(card.now)}</b>${card.before ? `  (antes <s>${formatCLP(card.before)}</s>, −${card.pct}%)` : ""}`
    : o.discountPct
      ? `💰 −${o.discountPct}%`
      : "";
  // Historial que trae el bot: "📉 Historial: $15.195 (26/11) · $16.490 (12/11)"; y si el precio de hoy es el más bajo.
  const hist = card.history ?? [];
  const cheapest = hist.length ? hist.reduce((a, b) => (b.price < a.price ? b : a)) : undefined;
  const verdict =
    card.now == null || !cheapest
      ? ""
      : card.now < cheapest.price
        ? "\n🏆 <b>Más bajo que todo su historial</b>"
        : card.now > cheapest.price
          ? `\n⚠️ Estuvo más barato: ${formatCLP(cheapest.price)} el ${cheapest.date}`
          : "";
  const historyLine = hist.length ? `📉 Historial: ${hist.map((h) => `${formatCLP(h.price)} (${h.date})`).join(" · ")}${verdict}` : "";
  const lines = [
    o.hot ? "🔥 <b>Oferta destacada</b>" : `🔔 <b>${esc(first)}</b>`,
    "",
    card.title ? `<b>${esc(card.title)}</b>` : esc(o.text.replace(/https?:\/\/\S+/g, "").trim().slice(0, 300)),
    price,
    historyLine,
    // El historial del mensaje ya dice si estuvo más barato: no se repite.
    verdict ? "" : esc(o.ownLine ?? ""),
    [store && `🏬 ${esc(store)}`, o.channelTitle && `📣 ${esc(o.channelTitle)}`].filter(Boolean).join("  ·  "),
    suspiciousDiscount(o.text, o.prices, o.discountPct ?? 0) ? "⚠️ Descuento dudoso: el precio anterior parece inflado." : "",
    o.stockLine ?? "",
    coupons.length ? `🎟️ Cupón: ${coupons.map((c) => `<code>${esc(c.code)}</code>`).join(", ")}` : "",
    why.length ? `<i>Por qué: ${esc([...new Set(why)].join(", "))}</i>` : "",
    "",
    [buy && `<a href="${esc(buy)}">🛒 Comprar${store ? ` en ${esc(store)}` : ""}</a>`, o.originalUrl && `<a href="${esc(o.originalUrl)}">💬 Ver mensaje</a>`, o.radarUrl && `<a href="${esc(o.radarUrl)}">📊 Rastreador</a>`]
      .filter(Boolean)
      .join("   "),
  ];
  const html = lines
    .filter((l, i, arr) => l !== "" || (i > 0 && arr[i - 1] !== ""))
    .join("\n")
    .trim();
  const plain = html
    .replace(/<a href="([^"]+)">([^<]+)<\/a>/g, "$2: $1\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
  return { html, plain };
}

export interface NotifyOptions {
  /** Descarga la foto de un mensaje leído con la cuenta dedicada (photo = "tg"). */
  photoFor?: (chatId: number, messageId: number) => Promise<Buffer | undefined>;
  /** Tiempo total para revisar stock en esta pasada; lo que no alcance se avisa "sin confirmar". */
  stockBudgetMs?: number;
  /** Para las pruebas. */
  checkStock?: typeof checkDealStock;
  cheaperElsewhere?: typeof cheaperElsewhere;
}

/** Avisa las coincidencias pendientes (Telegram si está vinculado; si no, correo si está activo). */
export async function notifyDealMatches(db: Database, appUrl: string, transport: Transport, opts: NotifyOptions = {}): Promise<number> {
  const rows = await db
    .select({ match: schema.dealMatches, post: schema.dealPosts, channel: schema.dealChannels, profile: schema.profiles })
    .from(schema.dealMatches)
    .innerJoin(schema.dealPosts, eq(schema.dealPosts.id, schema.dealMatches.postId))
    .innerJoin(schema.dealChannels, eq(schema.dealChannels.id, schema.dealPosts.channelId))
    .leftJoin(schema.profiles, eq(schema.profiles.id, schema.dealMatches.userId))
    .where(and(isNull(schema.dealMatches.notifiedAt), gt(schema.dealMatches.createdAt, new Date(Date.now() - 2 * 86_400_000))))
    .limit(100);

  let sent = 0;
  const stockUntil = Date.now() + (opts.stockBudgetMs ?? 60_000);
  const stockSeen = new Map<number, DealStock>();
  const marketSeen = new Map<number, boolean>();
  const ctx = new Map<string, { recent: DealId[]; taste: Taste }>();
  const digests = new Map<string, { chatId: number; wave?: string; list: { userId: string; postId: number; from: string; line: string; saved: number }[] }>();
  for (const { match, post, channel, profile } of rows) {
    let c = ctx.get(match.userId);
    if (!c) {
      c = { recent: await recentlyNotified(db, match.userId), taste: await tasteOf(db, match.userId, profile?.radarKeywords ?? []) };
      ctx.set(match.userId, c);
    }
    // Se "reserva" el aviso antes de mandarlo: si el PC y GitHub corren a la vez, solo uno lo envía.
    const claimed = await db
      .update(schema.dealMatches)
      .set({ notifiedAt: new Date() })
      .where(and(eq(schema.dealMatches.userId, match.userId), eq(schema.dealMatches.postId, match.postId), isNull(schema.dealMatches.notifiedAt)))
      .returning({ postId: schema.dealMatches.postId });
    if (!claimed.length) continue;
    // La fuente ya la dio por terminada.
    if (post.flags.includes(ENDED)) continue;
    // Alertas o radar en pausa: queda marcado como avisado, sin enviar.
    if (profile?.pauseAlerts || profile?.pauseRadar) continue;
    // Palabras que no quiere ver (/bloquear): valen también para lo ya detectado y para sus pedidos. Lo que sigue llega igual.
    if (!match.productIds.length && blockedWord(`${post.text} ${post.previewTitle ?? ""}`, profile?.radarBlockWords ?? [], profile?.radarCatsAlways)) continue;
    // Repetida (otro canal u otro texto), o "error de precio" dudoso o que no le interesa: queda sin enviar.
    const id = idOf(post);
    if (isRepeatDeal(id, c.recent)) continue;
    const onlyError = !match.hot && !match.productIds.length && match.reasons.every((r) => r === PRICE_ERROR);
    if (onlyError) {
      if (isGeneric(post.text) || suspiciousDiscount(post.text, post.prices, post.discountPct ?? 0) || (historyCheck(post.text)?.realPct ?? 1) <= 0) continue;
      if (tasteScore(post.text, c.taste, !profile?.radarCatsInclude.length).score <= -3) continue;
      if (!(await takeRateLimit(db, `price-error:${match.userId}`, PRICE_ERRORS_PER_DAY, 86_400))) continue;
    }
    // Último filtro (el único que consulta a la tienda): si ya se agotó, no se avisa.
    let stock = stockSeen.get(post.id);
    if (!stock) {
      stock = Date.now() < stockUntil ? await (opts.checkStock ?? checkDealStock)(db, post).catch((): DealStock => ({ state: "unknown" })) : { state: "unknown" };
      stockSeen.set(post.id, stock);
    }
    if (stock.state === "out") {
      await db.update(schema.dealPosts).set({ flags: sql`array_append(array_remove(${schema.dealPosts.flags}, ${SOLD_OUT}), ${SOLD_OUT})` }).where(eq(schema.dealPosts.id, post.id));
      continue;
    }
    // ¿Otra tienda lo vende más barato ahora? Entonces no es oferta. Lo que sigue o pidió llega igual.
    const forward = match.reasons.some((r) => r.startsWith(FORWARDED));
    if (!forward && !match.productIds.length && !match.reasons.some((r) => r.startsWith("Pediste")) && !isPriceGlitch(post) && id.price && Date.now() < stockUntil) {
      const title = dealCard({ text: post.text, previewTitle: post.previewTitle, links: post.links }).title;
      if (title && !marketSeen.has(post.id))
        marketSeen.set(post.id, !!(await (opts.cheaperElsewhere ?? cheaperElsewhere)(db, { title, price: id.price, url: (post.storeLinks as { url: string }[])[0]?.url }).catch(() => undefined)));
      if (marketSeen.get(post.id)) continue;
    }
    const addToDigest = (chatId: number, wave: string | undefined) => {
      const key = `${chatId}|${wave ?? ""}`;
      const d = digests.get(key) ?? { chatId, wave, list: [] };
      const saved = Number(match.reasons.find((r) => r.startsWith("Ahorra "))?.replace(/\D/g, "") ?? 0);
      d.list.push({ userId: match.userId, postId: post.id, from: post.privateFrom ?? "", line: forwardLine(post, originalMessageUrl(channel, post.externalId), saved), saved });
      digests.set(key, d);
    };
    const wave = match.reasons.find((r) => r.startsWith(WAVE))?.slice(WAVE.length + 1);
    if (wave && profile?.telegramChatId && transport.telegramRich) {
      addToDigest(profile.telegramChatId, wave);
      c.recent.push(id);
      continue;
    }
    if (forward && profile?.telegramChatId && transport.telegramRich && !(await takeRateLimit(db, `reenviado:${match.userId}`, FORWARDS_PER_HOUR, 3_600))) {
      addToDigest(profile.telegramChatId, undefined);
      c.recent.push(id);
      continue;
    }
    // Lo que sigue llega siempre; el resto lleva botones para aprender qué le sirve.
    const buttons = match.productIds.length
      ? undefined
      : [
          [
            { text: "👍 Me sirve", callback_data: `si:${post.id}` },
            { text: "👎 No me interesa", callback_data: `no:${post.id}` },
          ],
          ...(forward ? [MUTE_FORWARDS] : []),
        ];
    const { html, plain } = dealAlert({
      reasons: match.reasons,
      hot: match.hot,
      channelTitle: channel.title,
      text: post.text,
      previewTitle: post.previewTitle,
      links: post.links,
      storeLinks: post.storeLinks as { url: string; storeName: string }[],
      prices: post.prices,
      discountPct: post.discountPct,
      originalUrl: originalMessageUrl(channel, post.externalId),
      stockLine: stockLine(stock, id.price, extractCoupons(post.text).length > 0, post.postedAt),
      radarUrl: `${appUrl.replace(/\/+$/, "")}/radar/enviadas`,
      ownLine: ownHistoryLine(id.price, (await ownHistory(db, [post]).catch(() => undefined))?.get(post.id)),
    });
    try {
      if (profile?.telegramChatId) {
        if (transport.telegramRich) {
          // Foto: URL (canal público o imagen del mensaje) o la que descarga la cuenta dedicada ("tg").
          const photo =
            post.photo === "tg"
              ? channel.chatId != null && opts.photoFor
                ? await opts.photoFor(channel.chatId, post.externalId)
                : undefined
              : (post.photo ?? imageLink(post.links));
          await transport.telegramRich(profile.telegramChatId, html, photo, buttons);
        } else await transport.telegram(profile.telegramChatId, plain);
      } else if (profile?.emailAlerts) {
        const [u] = await db.execute<{ email: string | null }>(sql`select email from auth.users where id = ${match.userId}`);
        if (!u?.email) continue;
        await transport.email(u.email, `Radar: ${match.reasons[0]}`, plain);
      } else continue; // Sin Telegram ni correo: no hay a dónde mandarla.
      sent++;
      c.recent.push(id);
      // Queda en Radar → Enviadas. Si esto falla, el aviso ya salió: no se reintenta (llegaría dos veces).
      await db
        .update(schema.dealMatches)
        .set({ sentAt: new Date() })
        .where(and(eq(schema.dealMatches.userId, match.userId), eq(schema.dealMatches.postId, match.postId)))
        .catch(() => {});
    } catch {
      // Se libera para reintentar en la próxima pasada (hasta que pasen 2 días).
      await db
        .update(schema.dealMatches)
        .set({ notifiedAt: null })
        .where(and(eq(schema.dealMatches.userId, match.userId), eq(schema.dealMatches.postId, match.postId)));
      continue;
    }
  }
  for (const { chatId, wave, list } of digests.values()) {
    if (wave) list.sort((a, b) => b.saved - a.saved);
    for (let i = 0; i < list.length; i += FORWARDS_PER_DIGEST) {
      const part = list.slice(i, i + FORWARDS_PER_DIGEST);
      const from = [...new Set(part.map((x) => x.from).filter(Boolean))].slice(0, 3).map(esc).join(", ");
      const mine = and(eq(schema.dealMatches.userId, part[0]!.userId), inArray(schema.dealMatches.postId, part.map((x) => x.postId)));
      const title = wave
        ? `🌊 <b>Muchas ofertas de ${esc(wave)}</b>\nLas mejores de la última hora, por ahorro contra su precio más bajo anterior:`
        : `↪️ <b>${part.length === 1 ? "Otro reenviado" : `${part.length} reenviados más`}</b>${from ? ` de ${from}` : ""}`;
      const cat = wave && DEAL_CATEGORY_IDS.find((c) => DEAL_CATEGORIES[c].label === wave);
      const mute = wave ? (cat ? [[{ text: `🚫 No más ${wave}`, callback_data: `nocat:${cat}` }]] : undefined) : [MUTE_FORWARDS];
      try {
        await transport.telegramRich!(chatId, `${title}\n\n${part.map((x) => x.line).join("\n\n")}`, undefined, mute);
        sent += part.length;
        await db.update(schema.dealMatches).set({ sentAt: new Date() }).where(mine).catch(() => {});
      } catch {
        await db.update(schema.dealMatches).set({ notifiedAt: null }).where(mine);
      }
    }
  }
  return sent;
}

const MUTE_FORWARDS = [{ text: "🔕 No avisarme de reenviados", callback_data: "reenv:off" }];

/** Una oferta dentro de un mensaje agrupado: nombre, precio, ahorro y links. */
function forwardLine(post: typeof schema.dealPosts.$inferSelect, original?: string, saved = 0): string {
  const stores = post.storeLinks as { url: string; storeName: string }[];
  const card = dealCard({ text: post.text, previewTitle: post.previewTitle, links: [...stores.map((l) => l.url), ...post.links] });
  const link = stores[0]?.url ?? buyLinks(post.links, [])[0];
  const buy = link && storeHref(link);
  const title = (card.title ?? post.text.replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim()).slice(0, 90) || "Oferta";
  const price = card.now ? `<b>${formatCLP(card.now)}</b>${card.before ? ` (antes ${formatCLP(card.before)}, −${card.pct}%)` : ""}` : post.discountPct ? `−${post.discountPct}%` : "";
  const links = [buy && `<a href="${esc(buy)}">Comprar</a>`, original && `<a href="${esc(original)}">Ver mensaje</a>`].filter(Boolean).join(" · ");
  return [`• ${esc(title)}`, [price, saved ? `💚 ahorras ${formatCLP(saved)}` : "", links].filter(Boolean).join("  ")].filter(Boolean).join("\n");
}

// ─── Grupos (vía bot) ─────────────────────────────────────────────────────────

export async function enableGroupRadar(db: Database, userId: string, chatId: number, title: string) {
  const id = `g:${chatId}`;
  await db
    .insert(schema.dealChannels)
    .values({ id, kind: "group", chatId, title })
    .onConflictDoUpdate({ target: schema.dealChannels.id, set: { title } });
  await db
    .insert(schema.dealSubscriptions)
    .values({ userId, channelId: id })
    .onConflictDoUpdate({ target: [schema.dealSubscriptions.userId, schema.dealSubscriptions.channelId], set: { enabled: true } });
}

export async function disableGroupRadar(db: Database, userId: string, chatId: number) {
  await db
    .update(schema.dealSubscriptions)
    .set({ enabled: false })
    .where(and(eq(schema.dealSubscriptions.userId, userId), eq(schema.dealSubscriptions.channelId, `g:${chatId}`)));
}

/** Mensaje de un grupo con radar activo → se guarda y se cruza. Ignora grupos sin radar. */
export async function ingestGroupMessage(db: Database, chatId: number, post: RawPost): Promise<boolean> {
  const id = `g:${chatId}`;
  const channel = await db.query.dealChannels.findFirst({ where: eq(schema.dealChannels.id, id) });
  if (!channel) return false;
  const ids = await storePosts(db, id, [post]);
  await matchPosts(db, ids);
  if (ids.length) {
    await db
      .update(schema.dealChannels)
      .set({ lastPostId: Math.max(channel.lastPostId, post.id), lastCheckedAt: new Date() })
      .where(eq(schema.dealChannels.id, id));
  }
  return ids.length > 0;
}

// ─── Grupos leídos con una cuenta de Telegram dedicada (MTProto) ──────────────

/**
 * ¿Hay alguien con Telegram vinculado y el radar activo? Si todos lo pausaron, la cuenta dedicada no lee
 * los grupos (ni el PC ni GitHub).
 */
export async function radarWanted(db: Database): Promise<boolean> {
  const [row] = await db
    .select({ id: schema.profiles.id })
    .from(schema.profiles)
    .where(and(isNotNull(schema.profiles.telegramChatId), eq(schema.profiles.pauseRadar, false)))
    .limit(1);
  return !!row;
}

/** Estado de un grupo leído por la cuenta dedicada: hasta qué mensaje se leyó. */
export interface ReaderChatState {
  lastPostId: number;
}

/**
 * Estado de TODOS los grupos que lee la cuenta dedicada, por id de chat, en una sola consulta corta (antes era una
 * por grupo en cada pasada). Un grupo que no está es nuevo.
 */
export async function readerChatStates(db: Database): Promise<Map<number, ReaderChatState>> {
  const c = schema.dealChannels;
  const rows = await db.select({ chatId: c.chatId, lastPostId: c.lastPostId }).from(c).where(like(c.id, "u:%"));
  return new Map(rows.filter((r) => r.chatId != null).map((r) => [r.chatId!, { lastPostId: r.lastPostId }]));
}

/**
 * Guarda mensajes de un grupo que lee la cuenta dedicada y los cruza con los suscriptores.
 * La primera vez que aparece un grupo se suscribe a quienes tienen Telegram vinculado y sus mensajes
 * recientes se guardan sin avisar (son anteriores). Devuelve cuántos mensajes nuevos se guardaron.
 */
export async function ingestReaderChat(
  db: Database,
  chat: { chatId: number; title: string; handle?: string; broadcast?: boolean },
  posts: RawPost[],
  /** Estado del grupo (readerChatStates); `undefined` si es la primera vez que aparece. */
  existing: ReaderChatState | undefined,
): Promise<number> {
  const id = `u:${chat.chatId}`;
  if (!existing) {
    await db
      .insert(schema.dealChannels)
      .values({ id, kind: chat.broadcast ? "channel" : "group", chatId: chat.chatId, handle: chat.handle ?? null, title: chat.title, lastPostId: 0 });
    // Se suscribe a quienes tienen Telegram vinculado (los que recibirán los avisos).
    const owners = await db.select({ id: schema.profiles.id }).from(schema.profiles).where(isNotNull(schema.profiles.telegramChatId));
    for (const a of owners) {
      await db.insert(schema.dealSubscriptions).values({ userId: a.id, channelId: id }).onConflictDoNothing();
    }
  }
  const fresh = posts.filter((p) => p.id > (existing?.lastPostId ?? 0));
  const ids = await storePosts(db, id, fresh);
  if (existing) await matchPosts(db, ids);
  await db
    .update(schema.dealChannels)
    .set({
      title: chat.title,
      kind: chat.broadcast ? "channel" : "group",
      lastPostId: Math.max(existing?.lastPostId ?? 0, ...posts.map((p) => p.id)),
      lastCheckedAt: new Date(),
      lastError: null,
    })
    .where(eq(schema.dealChannels.id, id));
  return existing ? ids.length : 0;
}

// ─── Ofertas destacadas ───────────────────────────────────────────────────────

const HOT_WINDOW_MS = 6 * 3_600_000;

/** Actualiza reacciones y respuestas de mensajes recientes ya guardados (las ofertas buenas "explotan" después). */
export async function updateEngagement(db: Database, channelId: string, posts: RawPost[]): Promise<void> {
  const since = Date.now() - HOT_WINDOW_MS;
  const recent = posts.filter((p) => p.postedAt.getTime() >= since);
  if (!recent.length) return;
  // Un solo UPDATE que compara dentro de la base y no devuelve nada: lo que se manda a Supabase es gratis, lo que
  // baja no (antes bajaba los mensajes de 6 h en cada pasada solo para ver si algo había cambiado).
  const data = recent.map((p) => ({
    ext: p.id,
    reactions: p.reactions ?? 0,
    replies: p.replies ?? 0,
    bad: p.badReactions ?? 0,
    views: p.views ?? 0,
    forwards: p.forwards ?? 0,
    links: buyLinks(p.links, p.links),
    reply_to: p.replyTo ?? null,
    photo: p.photo || null,
    title: p.previewTitle || null,
  }));
  // - links: solo se completan si el mensaje no tenía (no pisa los ya resueltos al guardarlo).
  // - photo y preview_title: la vista previa del link Telegram la arma unos segundos después del mensaje.
  // - vistas: cambian siempre; se guardan solo si subieron bastante y en las primeras 3 h (cuando importan).
  await db.execute(sql`
    update deal_posts d set
      reactions = x.reactions,
      replies = x.replies,
      bad_reactions = x.bad,
      views = greatest(d.views, x.views),
      forwards = greatest(d.forwards, x.forwards),
      links = case when cardinality(d.links) = 0 then array(select jsonb_array_elements_text(x.links)) else d.links end,
      reply_to = coalesce(d.reply_to, x.reply_to),
      photo = coalesce(d.photo, x.photo),
      preview_title = coalesce(d.preview_title, x.title)
    from jsonb_to_recordset(${JSON.stringify(data)}::text::jsonb)
      as x(ext bigint, reactions int, replies int, bad int, views int, forwards int, links jsonb, reply_to bigint, photo text, title text)
    where d.channel_id = ${channelId} and d.external_id = x.ext
      and (
        d.reactions <> x.reactions or d.replies <> x.replies or d.bad_reactions <> x.bad
        or x.forwards > d.forwards
        or (x.views > d.views * 1.25 + 4 and d.posted_at > now() - interval '3 hours')
        or (cardinality(d.links) = 0 and jsonb_array_length(x.links) > 0)
        or (d.reply_to is null and x.reply_to is not null)
        or (d.photo is null and x.photo is not null)
        or (d.preview_title is null and x.title is not null)
      )
  `);
  await applyEdits(db, channelId, recent.filter((p) => p.edited && p.text.trim()));
}

/**
 * Mensajes editados por su autor: cambia el precio, aparece un cupón o quedan como "AGOTADO". Solo baja los id de los
 * que de verdad cambiaron. Si la IA leyó la foto, el texto guardado trae más que el original: ahí solo se mira si se agotó.
 */
async function applyEdits(db: Database, channelId: string, posts: RawPost[]): Promise<void> {
  if (!posts.length) return;
  const d = schema.dealPosts;
  const changed = (await db.execute(sql`
    select d.id::text as id, x.ext::text as ext, d.image_read_at is not null as from_image
    from deal_posts d join jsonb_to_recordset(${JSON.stringify(posts.map((p) => ({ ext: p.id, text: p.text })))}::text::jsonb) as x(ext bigint, text text) on d.external_id = x.ext
    where d.channel_id = ${channelId} and d.text <> x.text and not (d.image_read_at is not null and position(x.text in d.text) = 1)`)) as unknown as { id: string; ext: string; from_image: boolean }[];
  for (const c of changed) {
    const post = posts.find((p) => p.id === Number(c.ext))!;
    const id = Number(c.id);
    if (soldOutHeader(post.text))
      await db.update(d).set({ flags: sql`array_append(array_remove(${d.flags}, ${SOLD_OUT}), ${SOLD_OUT})` }).where(eq(d.id, id));
    if (c.from_image) continue;
    const a = analyzeDealText(post.text);
    const [row] = await db
      .update(d)
      .set({
        text: post.text,
        prices: a.prices,
        discountPct: a.discountPct ?? null,
        flags: sql`case when ${SOLD_OUT} = any(${d.flags}) then ${sql`array[${sql.join([...a.flags, SOLD_OUT].map((f) => sql`${f}`), sql`, `)}]::text[]`} else ${a.flags.length ? sql`array[${sql.join(a.flags.map((f) => sql`${f}`), sql`, `)}]::text[]` : sql`'{}'::text[]`} end`,
      })
      .where(eq(d.id, id))
      .returning({ previewTitle: d.previewTitle, links: d.links, storeLinks: d.storeLinks, postedAt: d.postedAt });
    if (!row) continue;
    const full = { ...row, text: post.text };
    await db.update(d).set(cardColumns(full)).where(eq(d.id, id));
    await savePrices(db, [full]);
    await saveCoupons(db, id, channelId, post.text, row.links, row.postedAt);
  }
}

/**
 * Mensajes necesarios para puntuar, y nada más: esta lectura corre en cada pasada (cada 5 min o menos) y bajar
 * todo lo de las últimas 9 h agotó el tráfico gratis de Supabase (5 GB al mes, dic 2026).
 * - Grupos: 9 h de conversación (de ahí sale "de qué se está hablando" y quién pide el link).
 * - Canales: solo lo que todavía puede avisarse. Pasados FRESH_MIN, un mensaje sin reacciones ni respuestas
 *   suficientes vale lo mismo que al salir, y hotGate ya no lo deja pasar.
 */
export async function hotContext(db: Database, groups: string[], channels: string[], now = Date.now()) {
  const p = schema.dealPosts;
  const ago = (min: number) => new Date(now - min * 60_000);
  const scope = [
    groups.length ? and(inArray(p.channelId, groups), gte(p.postedAt, ago(9 * 60))) : undefined,
    channels.length
      ? and(
          inArray(p.channelId, channels),
          gte(p.postedAt, ago(CROWD_MIN + 1)),
          or(gte(p.postedAt, ago(FRESH_MIN + 1)), gte(p.reactions, CROWD_REACTIONS), gte(p.replies, CROWD_REPLIES), gte(p.forwards, CROWD_FORWARDS)),
        )
      : undefined,
  ].filter((x) => x !== undefined);
  if (!scope.length) return [];
  return db
    .select({
      id: p.id,
      channelId: p.channelId,
      externalId: p.externalId,
      postedAt: p.postedAt,
      text: p.text,
      storeLinks: p.storeLinks,
      links: p.links,
      prices: p.prices,
      discountPct: p.discountPct,
      flags: p.flags,
      reactions: p.reactions,
      replies: p.replies,
      fingerprint: p.fingerprint,
      replyTo: p.replyTo,
      previewTitle: p.previewTitle,
      priceKeys: p.priceKeys,
      badReactions: p.badReactions,
      views: p.views,
      forwards: p.forwards,
    })
    .from(p)
    .where(and(gte(p.postedAt, ago(9 * 60)), or(...scope)));
}

/**
 * Revisa los mensajes recientes (hasta 3 h) y marca como "oferta destacada" los que pasan el umbral
 * de cada usuario (con tope diario y sin repetir la misma oferta vista en otro grupo).
 */
export async function scoreHotPosts(db: Database): Promise<number> {
  // Los gustos de cada persona van aparte: unidos a sus canales, se bajaban repetidos por cada canal.
  const pf = schema.profiles;
  const people = await db
    .select({ id: pf.id, radarHotLevel: pf.radarHotLevel, radarHotWords: pf.radarHotWords, radarKeywords: pf.radarKeywords, radarCatsInclude: pf.radarCatsInclude, radarCatsExclude: pf.radarCatsExclude, radarBlockWords: pf.radarBlockWords, radarCatsAlways: pf.radarCatsAlways, telegramChatId: pf.telegramChatId })
    .from(pf)
    .where(and(gt(pf.radarHotLevel, 0), eq(pf.pauseRadar, false)));
  if (!people.length) return 0;
  const ds = schema.dealSubscriptions;
  const rows = await db
    .select({ userId: ds.userId, channelId: ds.channelId, createdAt: ds.createdAt, kind: schema.dealChannels.kind })
    .from(ds)
    .innerJoin(schema.dealChannels, eq(schema.dealChannels.id, ds.channelId))
    .where(and(eq(ds.enabled, true), inArray(ds.userId, people.map((p) => p.id))));
  if (!rows.length) return 0;
  const byUser = new Map(people.map((p) => [p.id, p]));
  const subs = rows.map(({ kind, ...sub }) => ({ sub, kind, profile: byUser.get(sub.userId)! }));
  const groups = new Set(subs.filter((s) => s.kind === "group").map((s) => s.sub.channelId));
  const context = await hotContext(db, [...groups], [...new Set(subs.filter((s) => s.kind !== "group").map((s) => s.sub.channelId))]);
  // Solo se evalúa lo que todavía puede avisarse (ver hotGate); lo más antiguo de los grupos es contexto.
  const posts = context.filter(
    (p) => p.postedAt.getTime() >= Date.now() - (CROWD_MIN + 1) * 60_000 && (p.links.length > 0 || (p.storeLinks as unknown[]).length > 0),
  );
  if (!posts.length) return 0;
  const buzz = new Map<number, { count: number; word: string }>();
  const byChannel = new Map<string, typeof context>();
  for (const p of context) byChannel.set(p.channelId, [...(byChannel.get(p.channelId) ?? []), p]);
  // La conversación solo cuenta en chats donde la gente escribe (no en canales automáticos).
  for (const [ch, list] of byChannel) if (groups.has(ch)) for (const [id, b] of chatBuzz(list)) buzz.set(id, b);
  // "link?", "¿dónde?": en chats, la gente pide el link de lo que vale la pena.
  const asks = new Map<number, number>();
  for (const [ch, list] of byChannel) {
    if (!groups.has(ch)) continue;
    const marked = list.map((p) => ({
      id: p.id,
      externalId: p.externalId,
      text: p.text,
      postedAt: p.postedAt,
      replyTo: p.replyTo,
      isOffer: p.prices.length > 0 || p.discountPct != null || p.links.length > 0 || (p.storeLinks as unknown[]).length > 0,
    }));
    for (const [id, n] of linkAsksByPost(marked)) asks.set(id, n);
  }

  // Mínimo histórico de las publicaciones enlazadas que ya conocemos.
  const urls = [...new Set(posts.flatMap((p) => (p.storeLinks as { url: string }[]).map((l) => l.url)))];
  const histMin = new Map<string, number>();
  if (urls.length) {
    const rows = await db
      .select({
        url: schema.listings.url,
        min: sql<number | null>`min(least(coalesce(${schema.priceSnapshots.priceCard}, ${schema.priceSnapshots.priceNormal}), ${schema.priceSnapshots.priceNormal}))::int`,
      })
      .from(schema.listings)
      .innerJoin(schema.priceSnapshots, eq(schema.priceSnapshots.listingId, schema.listings.id))
      .where(inArray(schema.listings.url, urls))
      .groupBy(schema.listings.url);
    for (const r of rows) if (r.min) histMin.set(r.url, r.min);
  }

  const history = await ownHistory(db, posts);
  const rates = await forwardRates(db, [...new Set(posts.filter((p) => p.forwards >= CROWD_FORWARDS).map((p) => p.channelId))]);

  let marked = 0;
  // Lo de cada persona se lee una vez por pasada (antes: una vez por cada canal que sigue).
  const loadUser = async (userId: string, keywords: string[]) => {
    const recent = await db
      .select({ fingerprint: schema.dealPosts.fingerprint, channelId: schema.dealPosts.channelId, at: schema.dealMatches.createdAt })
      .from(schema.dealMatches)
      .innerJoin(schema.dealPosts, eq(schema.dealPosts.id, schema.dealMatches.postId))
      .where(
        and(
          eq(schema.dealMatches.userId, userId),
          eq(schema.dealMatches.hot, true),
          gte(schema.dealMatches.createdAt, new Date(Date.now() - 86_400_000)),
        ),
      );
    const already = await db
      .select({ postId: schema.dealMatches.postId })
      .from(schema.dealMatches)
      .where(and(eq(schema.dealMatches.userId, userId), inArray(schema.dealMatches.postId, posts.map((p) => p.id))));
    const channel1h = new Map<string, number>();
    for (const m of recent) if (m.at.getTime() >= Date.now() - 3_600_000) channel1h.set(m.channelId, (channel1h.get(m.channelId) ?? 0) + 1);
    return {
      seen: new Set(recent.map((r) => r.fingerprint)),
      channel1h,
      used: recent.length,
      used6h: recent.filter((m) => m.at.getTime() >= Date.now() - 6 * 3_600_000).length,
      already: new Set(already.map((r) => r.postId)),
      taste: await tasteOf(db, userId, keywords),
      /** Avisos de los últimos días con su texto (pesado): se lee solo si hay una oferta lista para avisar. */
      notified: undefined as DealId[] | undefined,
    };
  };
  const withPosts = new Set(posts.map((p) => p.channelId));
  const users = new Map<string, Awaited<ReturnType<typeof loadUser>>>();
  const plans: {
    sub: (typeof subs)[number]["sub"];
    profile: (typeof subs)[number]["profile"];
    level: (typeof HOT_LEVELS)[1 | 2 | 3];
    own: Awaited<ReturnType<typeof loadUser>>;
    scored: { p: (typeof posts)[number]; raw: number; saved: number; taste: number; born: number; score: number; reasons: string[] }[];
  }[] = [];
  for (const { sub, profile } of subs) {
    const level = HOT_LEVELS[profile.radarHotLevel as 1 | 2 | 3];
    if (!level || !withPosts.has(sub.channelId)) continue;
    let own = users.get(sub.userId);
    if (!own) {
      own = await loadUser(sub.userId, profile.radarKeywords);
      users.set(sub.userId, own);
    }
    const { already, taste } = own;

    const scored = posts
      .filter((p) => p.channelId === sub.channelId && p.postedAt >= sub.createdAt && !already.has(p.id))
      .map((p) => {
        const links = (p.storeLinks as { url: string }[]).map((l) => l.url);
        const mins = links.map((u) => histMin.get(u)).filter((n): n is number => !!n);
        const base = {
          text: p.text,
          prices: p.prices,
          discountPct: p.discountPct,
          flags: p.flags,
          historicalMin: mins.length ? Math.min(...mins) : null,
          known: historyEntries(history.get(p.id)),
          hasLink: p.links.length > 0 || (p.storeLinks as unknown[]).length > 0,
        };
        const r = hotScore({ ...base, reactions: p.reactions, replies: p.replies, badReactions: p.badReactions, forwards: p.forwards, views: p.views, forwardRate: rates.get(p.channelId), viewsRatio: viewsRatio(p, posts), buzz: buzz.get(p.id), linkAsks: asks.get(p.id) }, profile.radarHotWords);
        const born = hotScore(base, profile.radarHotWords).score;
        const t = tasteScore(p.text, taste, !profile.radarCatsInclude.length && !dealCategories(p.text).some((c) => profile.radarCatsAlways.includes(c)), r.saved);
        return { p, raw: r.score, saved: r.saved ?? 0, taste: t.score, born: born > 0 ? born + t.score : born, score: r.score > 0 ? r.score + t.score : r.score, reasons: t.score > 0 ? [...r.reasons, ...t.reasons] : r.reasons };
      })
      // Solo mensajes con link para comprar: sin link es una conversación (o el aviso no te sirve para comprar).
      .filter((c) => (c.p.links.length > 0 || (c.p.storeLinks as unknown[]).length > 0) && c.raw >= level.minScore)
      // Un error de precio evidente pasa aunque no sea de sus categorías; lo que bloqueó, no.
      .filter((c) => !blockedByFilters(c.p.text, { ...filtersOf(profile), ...(isPriceGlitch(c.p) && { include: [] }) }).blocked);
    plans.push({ sub, profile, level, own, scored });
  }

  // Muchas buenas del mismo tipo en menos de una hora: van juntas en un mensaje (notifyDealMatches) y no gastan el tope.
  for (const [userId, own] of users) {
    const mine = plans.filter((x) => x.sub.userId === userId);
    if (!mine[0]?.profile.telegramChatId) continue;
    const good = mine
      .flatMap((x) => x.scored)
      .filter((c) => c.saved >= WAVE_SAVING && c.taste > -3 && Date.now() - c.p.postedAt.getTime() < WAVE_MINUTES * 60_000 && !c.p.flags.includes(SOLD_OUT))
      .map((c) => ({ postId: c.p.id, deal: idOf(c.p), cats: dealCategories(c.p.text), saved: c.saved }));
    if (good.length < WAVE_MIN) continue;
    own.notified ??= await recentlyNotified(db, userId);
    for (const w of findWaves(good, own.notified)) {
      if (!(await takeRateLimit(db, `tanda:${userId}:${w.cat}`, 1, 2 * 3_600)) || !(await takeRateLimit(db, `tandas:${userId}`, 6, 86_400))) continue;
      const rows = await db
        .insert(schema.dealMatches)
        .values(w.best.map((b) => ({ userId, postId: b.postId, reasons: [`${WAVE} ${DEAL_CATEGORIES[w.cat].label}`, `Ahorra ${formatCLP(b.saved)}`] })))
        .onConflictDoNothing()
        .returning({ postId: schema.dealMatches.postId });
      marked += rows.length;
      for (const b of w.best) {
        own.already.add(b.postId);
        own.notified.push(b.deal);
      }
    }
  }

  for (const { sub, level, own, scored } of plans) {
    const { seen, channel1h, already } = own;
    const candidates = scored.filter((c) => c.score >= level.minScore && !already.has(c.p.id)).sort((a, b) => b.score - a.score);
    for (const c of candidates) {
      const glitch = isPriceGlitch(c.p);
      // El mismo link ya avisado a precio normal no frena el error de precio (lo repetido se mira más abajo, con el precio).
      if (!glitch && c.p.fingerprint && seen.has(c.p.fingerprint)) continue;
      const ageMin = (Date.now() - c.p.postedAt.getTime()) / 60_000;
      const inChannel = channel1h.get(c.p.channelId) ?? 0;
      // Duran minutos: no esperan cupo, con un máximo para que una tienda completa a $1 no llene el chat.
      if (glitch ? ageMin > FRESH_MIN || own.used >= level.dailyCap + 15 : !hotGate({ ageMin, score: c.score, bornScore: c.born, level, used24h: own.used, used6h: own.used6h, channel1h: inChannel })) continue;
      const id = idOf(c.p);
      own.notified ??= await recentlyNotified(db, sub.userId);
      if (isRepeatDeal(id, own.notified)) continue;
      const rows = await db
        .insert(schema.dealMatches)
        .values({ userId: sub.userId, postId: c.p.id, reasons: [`🔥 Oferta destacada: ${c.reasons.join(" · ")}`], hot: true })
        .onConflictDoNothing()
        .returning({ postId: schema.dealMatches.postId });
      if (rows.length) {
        marked++;
        own.used++;
        own.used6h++;
        if (c.p.fingerprint) seen.add(c.p.fingerprint);
        own.notified.push(id);
        channel1h.set(c.p.channelId, inChannel + 1);
      }
    }
  }
  return marked;
}

/** Reenvíos por vista normales de cada canal (3 días). Se calcula en la base: baja un número por canal. */
async function forwardRates(db: Database, channels: string[]): Promise<Map<string, number>> {
  if (!channels.length) return new Map();
  const p = schema.dealPosts;
  const rows = await db
    .select({ id: p.channelId, rate: sql<number>`(sum(${p.forwards})::float8 / nullif(sum(${p.views}), 0))` })
    .from(p)
    .where(and(inArray(p.channelId, channels), gt(p.views, 0), gte(p.postedAt, new Date(Date.now() - 3 * 86_400_000)), lt(p.postedAt, new Date(Date.now() - 2 * 3_600_000))))
    .groupBy(p.channelId);
  return new Map(rows.map((r) => [r.id, r.rate ?? 0]));
}

/** Cuántas veces más vista que los mensajes de su canal publicados casi a la misma hora (±30 min). */
export function viewsRatio(p: { id: number; channelId: string; postedAt: Date; views: number }, all: { id: number; channelId: string; postedAt: Date; views: number }[]): number | undefined {
  if (p.views < 200) return undefined;
  const near = all.filter((q) => q.id !== p.id && q.channelId === p.channelId && q.views > 0 && Math.abs(q.postedAt.getTime() - p.postedAt.getTime()) <= 30 * 60_000).map((q) => q.views).sort((a, b) => a - b);
  return near.length >= 3 ? p.views / near[Math.floor(near.length / 2)]! : undefined;
}

/** Marca los mensajes fijados de un canal (y desmarca los que ya no lo están). */
export async function savePinned(db: Database, chatId: number, posts: RawPost[]): Promise<void> {
  const id = `u:${chatId}`;
  // Un fijado viejo puede no estar guardado. No se avisa: no pasa por matchPosts.
  const recent = posts.filter((p) => Date.now() - p.postedAt.getTime() < 60 * 86_400_000);
  if (recent.length) await storePosts(db, id, recent);
  const ext = recent.map((p) => p.id);
  const p = schema.dealPosts;
  await db.update(p).set({ pinned: false }).where(and(eq(p.channelId, id), eq(p.pinned, true), ext.length ? sql`${p.externalId} not in (${sql.join(ext.map((e) => sql`${e}`), sql`, `)})` : undefined));
  if (ext.length) await db.update(p).set({ pinned: true }).where(and(eq(p.channelId, id), inArray(p.externalId, ext), eq(p.pinned, false)));
}

// ─── Cupones ──────────────────────────────────────────────────────────────────

/** Guarda los cupones del mensaje (uno por código y tienda; si se repite, se actualiza cuándo se vio). */
export async function saveCoupons(db: Database, postId: number, channelId: string, text: string, links: string[], at = new Date()): Promise<number> {
  // BIN de descuentos bancarios ("tarjetas que empiecen con 4567 89") del mismo mensaje.
  await saveBins(db, postId, channelId, text, links).catch(() => 0);
  // "KARY10 ya no funciona": si el mensaje dice que un código conocido murió, se marca como no disponible.
  const words = [...new Set((text.match(/[A-Za-z0-9][A-Za-z0-9_-]{3,23}/g) ?? []).map((w) => w.toUpperCase()))].filter(
    (w) => /\d/.test(w) || w.length >= 6,
  );
  const dead = words.filter((w) => couponLooksDead(text, w));
  if (dead.length) {
    await db
      .update(schema.dealCoupons)
      .set({ expiredAt: new Date(), expiredReason: "grupo" })
      .where(and(inArray(schema.dealCoupons.code, dead), isNull(schema.dealCoupons.expiredAt)));
  }
  const coupons = extractCoupons(text).filter((c) => !dead.includes(c.code));
  if (!coupons.length) return 0;
  const main = detectStore(text, links) ?? null;
  for (const c of coupons) {
    // Listas de varias apps (Odum): "Rappi: Banco de Chile" dice de cuál es cada código.
    const store = c.benefit?.match(/^(PedidosYa|Rappi|Uber Eats): /)?.[1] ?? main;
    if (store) {
      // El mismo código visto antes sin tienda: ahora sabemos de cuál es (se combinan).
      await db.delete(schema.dealCoupons).where(and(eq(schema.dealCoupons.code, c.code), eq(schema.dealCoupons.storeKey, "")));
    } else {
      // Sin tienda en este mensaje, pero el código ya se conoce con tienda: se actualiza ese.
      const known = await db
        .update(schema.dealCoupons)
        .set({ lastSeenAt: sql`greatest(${schema.dealCoupons.lastSeenAt}, ${at.toISOString()}::timestamptz)` })
        .where(and(eq(schema.dealCoupons.code, c.code), sql`${schema.dealCoupons.storeKey} <> ''`))
        .returning({ id: schema.dealCoupons.id });
      if (known.length) continue;
    }
    await db
      .insert(schema.dealCoupons)
      .values({ code: c.code, store, storeKey: store ?? "", benefit: c.benefit ?? null, minPurchase: c.minPurchase ?? null, postId, channelId, firstSeenAt: at, lastSeenAt: at })
      .onConflictDoUpdate({
        target: [schema.dealCoupons.code, schema.dealCoupons.storeKey],
        set: {
          // Un mensaje viejo (fijado o editado) no vuelve "reciente" al cupón.
          lastSeenAt: sql`greatest(${schema.dealCoupons.lastSeenAt}, excluded.last_seen_at)`,
          postId: sql`case when excluded.last_seen_at >= ${schema.dealCoupons.lastSeenAt} then excluded.post_id else ${schema.dealCoupons.postId} end`,
          channelId: sql`case when excluded.last_seen_at >= ${schema.dealCoupons.lastSeenAt} then excluded.channel_id else ${schema.dealCoupons.channelId} end`,
          benefit: sql`coalesce(excluded.benefit, ${schema.dealCoupons.benefit})`,
          minPurchase: sql`coalesce(excluded.min_purchase, ${schema.dealCoupons.minPurchase})`,
          // Publicado de nuevo 12 h después de marcarse como no disponible: vuelve (suelen reactivarse).
          expiredAt: sql`case when ${schema.dealCoupons.expiredAt} < excluded.last_seen_at - interval '12 hours' then null else ${schema.dealCoupons.expiredAt} end`,
          expiredReason: sql`case when ${schema.dealCoupons.expiredAt} < excluded.last_seen_at - interval '12 hours' then null else ${schema.dealCoupons.expiredReason} end`,
        },
      });
  }
  return coupons.length;
}

const STORES_FIXED = "tiendas_marcas_v1";

/** Una sola vez: corrige cupones y ofertas guardados con una tienda que en realidad era una marca ("L'Oréal Paris"). */
export async function fixBrandStoresOnce(db: Database): Promise<number> {
  const [done] = await db.select({ id: schema.botState.id }).from(schema.botState).where(eq(schema.botState.id, STORES_FIXED)).limit(1);
  if (done) return 0;
  const c = schema.dealCoupons;
  const p = schema.dealPosts;
  const suspects = ["Paris", "Corona", "Jumbo", "Easy", "Lider"];
  let fixed = 0;
  const coupons = await db
    .select({ id: c.id, code: c.code, store: c.store, text: p.text, links: p.links })
    .from(c)
    .innerJoin(p, eq(p.id, c.postId))
    .where(inArray(c.store, suspects));
  for (const x of coupons) {
    const store = detectStore(x.text, x.links) ?? null;
    if (store === x.store) continue;
    // Si el código ya estaba guardado con la tienda correcta, este duplicado solo deja de decir la equivocada.
    const free = sql`not exists (select 1 from deal_coupons o where o.code = ${x.code} and o.store_key = ${store ?? ""})`;
    const ok = await db.update(c).set({ store, storeKey: store ?? "" }).where(and(eq(c.id, x.id), free)).returning({ id: c.id });
    if (!ok.length) await db.update(c).set({ store, storeKey: `duplicado:${x.id}`, expiredAt: new Date(), expiredReason: "usuario" }).where(eq(c.id, x.id));
    fixed++;
  }
  const posts = await db
    .select({ id: p.id, store: p.store, text: p.text, previewTitle: p.previewTitle, links: p.links, storeLinks: p.storeLinks, postedAt: p.postedAt })
    .from(p)
    .where(and(inArray(p.store, suspects), gte(p.postedAt, new Date(Date.now() - 3 * 86_400_000))));
  for (const x of posts) {
    const card = cardColumns(x);
    if (card.store === x.store) continue;
    await db.update(p).set(card).where(eq(p.id, x.id));
    fixed++;
  }
  await db.insert(schema.botState).values({ id: STORES_FIXED }).onConflictDoNothing();
  return fixed;
}

/** Lo que se dijo antes en el mismo grupo (3 h, 15 mensajes): primero el mensaje al que responde, después del más cercano al más lejano. */
async function talkBefore(db: Database, postId: number): Promise<{ at: Date; before: string[] }> {
  const [p] = await db
    .select({ channelId: schema.dealPosts.channelId, ext: schema.dealPosts.externalId, at: schema.dealPosts.postedAt, replyTo: schema.dealPosts.replyTo })
    .from(schema.dealPosts)
    .where(eq(schema.dealPosts.id, postId));
  if (!p) return { at: new Date(), before: [] };
  const rows = await db
    .select({ text: schema.dealPosts.text, ext: schema.dealPosts.externalId })
    .from(schema.dealPosts)
    .where(
      and(
        eq(schema.dealPosts.channelId, p.channelId),
        lt(schema.dealPosts.externalId, p.ext),
        or(
          p.replyTo ? eq(schema.dealPosts.externalId, p.replyTo) : undefined,
          and(gte(schema.dealPosts.externalId, p.ext - 15), gte(schema.dealPosts.postedAt, new Date(p.at.getTime() - 3 * 3_600_000))),
        ),
      ),
    )
    .orderBy(desc(schema.dealPosts.externalId));
  return { at: p.at, before: rows.sort((a, b) => Number(b.ext === p.replyTo) - Number(a.ext === p.replyTo)).map((r) => r.text) };
}

/** Guarda los BIN del mensaje (uno por BIN: es del banco, no de la tienda; si se repite, se actualiza cuándo se vio). */
export async function saveBins(db: Database, postId: number, channelId: string, text: string, links: string[]): Promise<number> {
  // Casi ningún mensaje trae 6 dígitos sueltos: solo en ese caso se mira la conversación anterior.
  // (Con una pregunta imaginaria sobre tarjetas: si ni así hay un BIN, no vale la pena consultar la base.)
  if (!findBins(text, ["tarjeta"]).length) return 0;
  const { at, before } = await talkBefore(db, postId);
  const bins = findBins(text, before);
  if (!bins.length) return 0;
  const inText = detectStore(text, links);
  for (const b of bins) {
    const store = inText ?? b.store ?? null;
    await db
      .insert(schema.dealBins)
      .values({ bin: b.bin, bank: b.bank ?? null, stores: store ? [store] : [], benefit: b.benefit ?? null, cardType: b.type ?? null, cardTier: b.tier ?? null, postId, channelId, firstSeenAt: at, lastSeenAt: at })
      .onConflictDoUpdate({
        target: [schema.dealBins.bin, schema.dealBins.storeKey],
        set: {
          lastSeenAt: at,
          postId,
          channelId,
          benefit: sql`coalesce(excluded.benefit, ${schema.dealBins.benefit})`,
          stores: sql`(select coalesce(array_agg(distinct x), '{}') from unnest(${schema.dealBins.stores} || excluded.stores) x)`,
          // Manda lo que ya había: pudo corregirlo una persona.
          bank: sql`coalesce(${schema.dealBins.bank}, excluded.bank)`,
          cardType: sql`coalesce(${schema.dealBins.cardType}, excluded.card_type)`,
          cardTier: sql`coalesce(${schema.dealBins.cardTier}, excluded.card_tier)`,
        },
      });
  }
  return bins.length;
}

/** "Me sirvió" / "no pasó": se suma al BIN del que hablan (el del propio mensaje, el que responde, o el recién publicado). */
export async function saveBinVerdict(db: Database, channelId: string, post: RawPost): Promise<boolean> {
  const works = binVerdict(post.text);
  if (works === undefined) return false;
  const p = schema.dealPosts;
  const before = await db
    .select({ text: p.text, ext: p.externalId })
    .from(p)
    .where(
      and(
        eq(p.channelId, channelId),
        lt(p.externalId, post.id),
        post.replyTo ? eq(p.externalId, post.replyTo) : and(gte(p.externalId, post.id - 6), gte(p.postedAt, new Date(post.postedAt.getTime() - 3_600_000))),
      ),
    )
    .orderBy(desc(p.externalId));
  for (const text of [post.text, ...before.map((b) => b.text)]) {
    const bins = [...text.matchAll(/(?<![\d$.,])([2-6]\d{3})[\s-]?(\d{2})(?![\d%]|[\s.-]?\d{3})/g)].map((m) => `${m[1]}${m[2]}`);
    if (!bins.length) continue;
    const b = schema.dealBins;
    const done = await db
      .update(b)
      .set(works ? { groupYes: sql`${b.groupYes} + 1` } : { groupNo: sql`${b.groupNo} + 1` })
      .where(inArray(b.bin, bins))
      .returning({ id: b.id });
    if (done.length) return true;
  }
  return false;
}

/** Avisa por Telegram de los BIN nuevos de los bancos que cada persona eligió (Cupones → Tarjetas y BIN). */
export async function notifyNewBins(db: Database, appUrl: string, transport: Transport): Promise<number> {
  const people = await db
    .select()
    .from(schema.profiles)
    .where(and(sql`cardinality(${schema.profiles.binBanks}) > 0`, isNotNull(schema.profiles.telegramChatId), eq(schema.profiles.pauseAlerts, false), eq(schema.profiles.pauseRadar, false)));
  let sent = 0;
  for (const p of people) {
    const fresh = await db
      .select({ b: schema.dealBins, title: schema.dealChannels.title })
      .from(schema.dealBins)
      .innerJoin(schema.dealChannels, eq(schema.dealChannels.id, schema.dealBins.channelId))
      .innerJoin(schema.dealSubscriptions, and(eq(schema.dealSubscriptions.channelId, schema.dealBins.channelId), eq(schema.dealSubscriptions.userId, p.id), eq(schema.dealSubscriptions.enabled, true)))
      .where(gt(schema.dealBins.id, p.binAlertLastId))
      .orderBy(schema.dealBins.id)
      .limit(30);
    if (!fresh.length) continue;
    // Se reserva antes de mandar: si el PC y GitHub corren a la vez, solo uno avisa.
    const last = fresh.at(-1)!.b.id;
    const claimed = await db
      .update(schema.profiles)
      .set({ binAlertLastId: last })
      .where(and(eq(schema.profiles.id, p.id), eq(schema.profiles.binAlertLastId, p.binAlertLastId)))
      .returning({ id: schema.profiles.id });
    const mine = fresh.filter(({ b }) => p.binBanks.includes("*") || (b.bank && p.binBanks.includes(b.bank)));
    if (!claimed.length || !mine.length) continue;
    const { html, plain } = binAlert(mine.map(({ b, title }) => ({ ...b, channel: title })), appUrl);
    try {
      if (transport.telegramRich) await transport.telegramRich(p.telegramChatId!, html);
      else await transport.telegram(p.telegramChatId!, plain);
      sent++;
    } catch {
      await db.update(schema.profiles).set({ binAlertLastId: p.binAlertLastId }).where(eq(schema.profiles.id, p.id));
    }
  }
  return sent;
}

const escBin = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function binAlert(
  bins: { bin: string; bank: string | null; cardType: string | null; cardTier: string | null; benefit: string | null; stores: string[]; channel: string | null }[],
  appUrl: string,
): { html: string; plain: string } {
  const line = (b: (typeof bins)[number], code: string, esc: (s: string) => string) => {
    const kind = [b.bank ?? "Banco sin identificar", cardNetwork(b.bin), CARD_TYPES[b.cardType as CardType], CARD_TIERS[b.cardTier as CardTier]].filter(Boolean).join(" · ");
    const info = [b.benefit?.slice(0, 100), b.stores.length && `lo pidieron para ${b.stores.slice(0, 3).join(", ")}`, b.channel].filter(Boolean).join(" · ");
    return `${code} ${esc(kind)}${info ? `\n${esc(info)}` : ""}`;
  };
  const title = bins.length === 1 ? "BIN nuevo" : `${bins.length} BIN nuevos`;
  const url = `${appUrl.replace(/\/+$/, "")}/cupones/tarjetas`;
  return {
    html: `💳 <b>${title}</b>\n\n${bins.map((b) => line(b, `<code>${b.bin}</code>`, escBin)).join("\n\n")}\n\n<a href="${escBin(url)}">Ver y marcar si funciona</a>`,
    plain: `💳 ${title}\n\n${bins.map((b) => line(b, b.bin, (x) => x)).join("\n\n")}\n\n${url}`,
  };
}

const BINS_DONE = "bins_conversacion_v1";

/** Una sola vez (queda anotado al terminar): BIN de los mensajes ya guardados de los últimos 30 días. */
export async function backfillBinsOnce(db: Database): Promise<number> {
  const [done] = await db.select({ id: schema.botState.id }).from(schema.botState).where(eq(schema.botState.id, BINS_DONE)).limit(1);
  if (done) return 0;
  const posts = await db
    .select({ id: schema.dealPosts.id, channelId: schema.dealPosts.channelId, text: schema.dealPosts.text, links: schema.dealPosts.links })
    .from(schema.dealPosts)
    .where(and(gte(schema.dealPosts.postedAt, new Date(Date.now() - 30 * 86_400_000)), sql`${schema.dealPosts.text} ~ '(^|[^0-9])[2-6][0-9]{3}[ .-]?[0-9]{2}($|[^0-9])'`))
    .orderBy(schema.dealPosts.postedAt);
  let n = 0;
  for (const p of posts) n += await saveBins(db, p.id, p.channelId, p.text, p.links);
  await db.insert(schema.botState).values({ id: BINS_DONE }).onConflictDoNothing();
  return n;
}

/** Recorre mensajes ya guardados (para llenar la pestaña con lo de los últimos días). */
export async function backfillCoupons(db: Database, days = 14): Promise<number> {
  const posts = await db
    .select({ id: schema.dealPosts.id, channelId: schema.dealPosts.channelId, text: schema.dealPosts.text, links: schema.dealPosts.links, postedAt: schema.dealPosts.postedAt })
    .from(schema.dealPosts)
    .where(gte(schema.dealPosts.postedAt, new Date(Date.now() - days * 86_400_000)))
    .orderBy(schema.dealPosts.postedAt);
  let n = 0;
  for (const p of posts) n += await saveCoupons(db, p.id, p.channelId, p.text, p.links, p.postedAt);
  return n;
}
