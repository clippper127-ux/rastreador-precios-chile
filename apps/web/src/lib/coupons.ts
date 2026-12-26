import "server-only";
import { anonymize, detectStore, extractBankPromos, ODUM, onlyAsBrand, postUrl, type CardTier, type CardType } from "@rastreador/core";
import { schema } from "@rastreador/db";
import { and, desc, eq, gte, ilike, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { unstable_cache } from "next/cache";
import { db } from "./db";

export interface CouponRow {
  id: number;
  code: string;
  store: string | null;
  benefit: string | null;
  minPurchase: number | null;
  firstSeenAt: Date;
  lastSeenAt: Date;
  channelTitle: string;
  messageUrl: string | null;
  /** No disponible: quién lo marcó ("usuario" o "grupo") y cuándo. */
  expiredAt: Date | null;
  expiredReason: string | null;
}

export const NO_STORE = "sin-tienda";

/**
 * Cupones de los últimos `days` días, solo de canales y grupos que el usuario tiene activos en el Radar.
 * Filtros: tienda (o NO_STORE) y texto libre (código, tienda o beneficio).
 */
export async function getCoupons(userId: string, opts: { store?: string; q?: string; days?: number } = {}) {
  const d = db();
  const subs = await d
    .select({ id: schema.dealSubscriptions.channelId })
    .from(schema.dealSubscriptions)
    .where(and(eq(schema.dealSubscriptions.userId, userId), eq(schema.dealSubscriptions.enabled, true)));
  const channelIds = subs.map((s) => s.id);
  if (!channelIds.length) return { coupons: [] as CouponRow[], stores: [] as { name: string; count: number }[] };

  const since = new Date(Date.now() - (opts.days ?? 14) * 86_400_000);
  const base = and(inArray(schema.dealCoupons.channelId, channelIds), gte(schema.dealCoupons.lastSeenAt, since));
  // El conteo por tienda lo hace la base, y de cada cupón baja solo lo que se muestra (tráfico gratis de Supabase).
  const k = schema.dealCoupons;
  const all = d
    .select({ store: k.store, count: sql<number>`count(*)::int` })
    .from(k)
    .where(base)
    .groupBy(k.store);
  const found = d
    .select({
      c: {
        id: k.id,
        code: k.code,
        store: k.store,
        benefit: k.benefit,
        minPurchase: k.minPurchase,
        firstSeenAt: k.firstSeenAt,
        lastSeenAt: k.lastSeenAt,
        expiredAt: k.expiredAt,
        expiredReason: k.expiredReason,
      },
      ch: { title: schema.dealChannels.title, handle: schema.dealChannels.handle },
      post: { externalId: schema.dealPosts.externalId },
    })
    .from(schema.dealCoupons)
    .innerJoin(schema.dealChannels, eq(schema.dealChannels.id, schema.dealCoupons.channelId))
    .leftJoin(schema.dealPosts, eq(schema.dealPosts.id, schema.dealCoupons.postId))
    .where(
      and(
        base,
        opts.store === NO_STORE ? isNull(schema.dealCoupons.store) : opts.store ? eq(schema.dealCoupons.store, opts.store) : undefined,
        opts.q
          ? or(
              ilike(schema.dealCoupons.code, `%${opts.q}%`),
              ilike(schema.dealCoupons.store, `%${opts.q}%`),
              ilike(schema.dealCoupons.benefit, `%${opts.q}%`),
            )
          : undefined,
      ),
    )
    .orderBy(desc(schema.dealCoupons.lastSeenAt))
    .limit(200);

  const [rows, allRows] = await Promise.all([found, all]);
  const counts = new Map<string, number>();
  for (const r of allRows) counts.set(r.store ?? NO_STORE, (counts.get(r.store ?? NO_STORE) ?? 0) + r.count);

  return {
    // Buscar "paris" no es buscar "L'Oréal Paris".
    coupons: rows.filter(({ c }) => !opts.q || !onlyAsBrand(`${c.store ?? ""} ${c.benefit ?? ""}`, opts.q)).map(
      ({ c, ch, post }): CouponRow => ({
        id: c.id,
        code: c.code,
        store: c.store,
        benefit: c.benefit,
        minPurchase: c.minPurchase,
        firstSeenAt: c.firstSeenAt,
        lastSeenAt: c.lastSeenAt,
        channelTitle: ch.title ?? ch.handle ?? "Telegram",
        messageUrl: ch.handle && post?.externalId ? postUrl(ch.handle, post.externalId) : null,
        expiredAt: c.expiredAt,
        expiredReason: c.expiredReason,
      }),
    ),
    stores: [...counts]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => (a.name === NO_STORE ? 1 : b.name === NO_STORE ? -1 : b.count - a.count)),
  };
}

/** ¿Este cupón viene de un canal o grupo que el usuario tiene en su Radar? (para poder marcarlo). */
export async function userCanSeeCoupon(userId: string, couponId: number): Promise<boolean> {
  const [row] = await db()
    .select({ id: schema.dealCoupons.id })
    .from(schema.dealCoupons)
    .innerJoin(
      schema.dealSubscriptions,
      and(eq(schema.dealSubscriptions.channelId, schema.dealCoupons.channelId), eq(schema.dealSubscriptions.userId, userId)),
    )
    .where(eq(schema.dealCoupons.id, couponId))
    .limit(1);
  return !!row;
}

export interface BinRow {
  id: number;
  bin: string;
  bank: string | null;
  /** Tiendas para las que lo compartieron (informativo). */
  stores: string[];
  benefit: string | null;
  type: CardType | null;
  tier: CardTier | null;
  /** A cuántas personas les funcionó o no, y qué dijiste tú. */
  yes: number;
  no: number;
  /** Lo que dijeron en los grupos ("me sirvió", "no pasó"). */
  groupYes: number;
  groupNo: number;
  mine: boolean | null;
  lastSeenAt: Date;
  channelTitle: string;
  messageUrl: string | null;
}

async function activeChannelIds(userId: string): Promise<string[]> {
  const subs = await db()
    .select({ id: schema.dealSubscriptions.channelId })
    .from(schema.dealSubscriptions)
    .where(and(eq(schema.dealSubscriptions.userId, userId), eq(schema.dealSubscriptions.enabled, true)));
  return subs.map((s) => s.id);
}

/** BIN de los canales y grupos que el usuario tiene activos en el Radar (30 días) y campañas con tarjetas (14 días). */
export async function getCards(userId: string): Promise<{ bins: BinRow[]; promos: PromoRow[]; alertBanks: string[]; telegram: boolean }> {
  const [ids, profile] = await Promise.all([activeChannelIds(userId), db().query.profiles.findFirst({ where: eq(schema.profiles.id, userId) })]);
  const [bins, promos] = await Promise.all([getBins(userId, ids), ids.length ? getPromos(ids) : []]);
  return { bins, promos, alertBanks: profile?.binBanks ?? [], telegram: !!profile?.telegramChatId };
}

async function getBins(userId: string, channelIds: string[], days = 30): Promise<BinRow[]> {
  const v = schema.dealBinVotes;
  const rows = await db()
    .select({
      b: schema.dealBins,
      ch: { title: schema.dealChannels.title, handle: schema.dealChannels.handle },
      post: { externalId: schema.dealPosts.externalId },
      yes: sql<number>`(select count(*)::int from ${v} where ${v.binId} = ${schema.dealBins.id} and ${v.works})`,
      no: sql<number>`(select count(*)::int from ${v} where ${v.binId} = ${schema.dealBins.id} and not ${v.works})`,
      mine: v.works,
    })
    .from(schema.dealBins)
    .leftJoin(schema.dealChannels, eq(schema.dealChannels.id, schema.dealBins.channelId))
    .leftJoin(schema.dealPosts, eq(schema.dealPosts.id, schema.dealBins.postId))
    .leftJoin(v, and(eq(v.binId, schema.dealBins.id), eq(v.userId, userId)))
    .where(
      or(
        // Los agregados a mano se quedan; los de los grupos, 30 días.
        sql`${userId}::uuid = any(${schema.dealBins.addedBy})`,
        and(channelIds.length ? inArray(schema.dealBins.channelId, channelIds) : sql`false`, gte(schema.dealBins.lastSeenAt, new Date(Date.now() - days * 86_400_000))),
      ),
    )
    .orderBy(desc(schema.dealBins.lastSeenAt))
    .limit(200);
  return rows.map(({ b, ch, post, yes, no, mine }) => ({
    id: b.id,
    bin: b.bin,
    bank: b.bank,
    stores: b.stores,
    benefit: b.benefit,
    type: b.cardType as CardType | null,
    tier: b.cardTier as CardTier | null,
    yes,
    no,
    mine,
    groupYes: b.groupYes,
    groupNo: b.groupNo,
    lastSeenAt: b.lastSeenAt,
    channelTitle: ch ? (ch.title ?? ch.handle ?? "Telegram") : "Agregado a mano",
    // Los recopilados en Odum no vienen de un mensaje guardado: llevan al tema donde la comunidad los junta.
    messageUrl: ch?.handle && post?.externalId ? postUrl(ch.handle, post.externalId) : ch?.handle === ODUM.handle ? postUrl(ODUM.handle, ODUM.binsTopic) : null,
  }));
}

export interface PromoRow {
  bank: string;
  store: string | null;
  benefit: string;
  postedAt: Date;
  channelTitle: string;
  messageUrl: string | null;
}

/** Descuentos con tarjetas y bancos publicados en los grupos (14 días). Lee muchos mensajes: se guarda 1 h para no gastar tráfico de la base. */
async function getPromos(channelIds: string[]): Promise<PromoRow[]> {
  const rows = await cachedPromos([...channelIds].sort());
  // La caché guarda texto: las fechas vuelven como string.
  return rows.map((r) => ({ ...r, postedAt: new Date(r.postedAt) }));
}

const cachedPromos = unstable_cache(readPromos, ["promos-tarjetas-v2"], { revalidate: 3_600 });

async function readPromos(channelIds: string[]): Promise<PromoRow[]> {
  const p = schema.dealPosts;
  const rows = await db()
    .select({ text: p.text, links: p.links, externalId: p.externalId, postedAt: p.postedAt, title: schema.dealChannels.title, handle: schema.dealChannels.handle })
    .from(p)
    .innerJoin(schema.dealChannels, eq(schema.dealChannels.id, p.channelId))
    .where(
      and(
        inArray(p.channelId, channelIds),
        gte(p.postedAt, new Date(Date.now() - 14 * 86_400_000)),
        sql`${p.text} ~* '(tarjeta|banco|cuotas|cashback|cmr|mach|tenpo|santander|bci|itau|itaú|scotiabank)'`,
        sql`${p.text} ~* '[0-9]+ ?%|sin inter|[$] ?[0-9]'`,
      ),
    )
    .orderBy(desc(p.postedAt))
    .limit(250);
  const out = new Map<string, PromoRow>();
  for (const r of rows)
    for (const x of extractBankPromos(r.text)) {
      // "¿Alguien sabe si con BCI hay 30%?" es una pregunta, no una campaña.
      if (x.benefit.includes("?")) continue;
      const store = detectStore(r.text, r.links) ?? null;
      const key = `${x.bank}|${store}|${(x.benefit.match(/\d+/g) ?? []).join("-")}`;
      if (!out.has(key))
        out.set(key, {
          bank: x.bank,
          store,
          benefit: anonymize(x.benefit),
          postedAt: r.postedAt,
          channelTitle: r.title ?? r.handle ?? "Telegram",
          messageUrl: r.handle ? postUrl(r.handle, r.externalId) : null,
        });
    }
  return [...out.values()].slice(0, 60);
}

/** ¿Este BIN viene de un grupo que el usuario tiene en su Radar? (para poder votarlo o corregirlo). */
export async function userCanSeeBin(userId: string, binId: number): Promise<boolean> {
  const [row] = await db()
    .select({ id: schema.dealBins.id })
    .from(schema.dealBins)
    .leftJoin(schema.dealSubscriptions, and(eq(schema.dealSubscriptions.channelId, schema.dealBins.channelId), eq(schema.dealSubscriptions.userId, userId)))
    .where(and(eq(schema.dealBins.id, binId), or(isNotNull(schema.dealSubscriptions.userId), sql`${userId}::uuid = any(${schema.dealBins.addedBy})`)))
    .limit(1);
  return !!row;
}
