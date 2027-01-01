import {
  blockedByFilters,
  categoryNamed,
  containsAnyWord,
  chileToday,
  dealCard,
  dealId,
  DEAL_CATEGORIES,
  DEAL_CATEGORY_IDS,
  COUPON_FRESH_DAYS,
  couponFor,
  isStaleCoupon,
  detectStore,
  type StoreCoupon,
  onlyAsBrand,
  formatCLP,
  isRepeatDeal,
  cleanBenefit,
  huntStoreName,
  type HuntPromo,
  type HuntSource,
  isBankPage,
  isConfirmed,
  splitServices,
  mergeHunt,
  mergePromos,
  muteOptions,
  type DealCategory,
  type DealId,
  type HuntItem,
  CARD_TIERS,
  CARD_TYPES,
  type CardTier,
  type DealRequest,
  type CardType,
  storeHref,
} from "@rastreador/core";
import { activeCoupons, judgeDeal, type Judged } from "./judge";
import { addShopping, compareShopping, groceryName, listShopping, shoppingLookup } from "./shopping";
import { addRequest, listRequests, recentForRequest, removeRequest, REQUESTS_MAX, requestText } from "./requests";
import { and, desc, eq, gte, inArray, isNull, or, sql, type AnyColumn } from "drizzle-orm";
import type { Database } from "./client";
import { createHunt, getHunt, HUNTS_PER_DAY, knownCodes, runWebHunt } from "./coupon-hunt";
import { buyLinks, filtersOf, originalMessageUrl } from "./radar";
import * as schema from "./schema";
import { SOLD_OUT } from "./stock-check";
import { takeRateLimit } from "./rate-limit";

/*
 * Respuestas del bot de Telegram (/lista, /cupones, /buscar...). Solo datos del dueño del chat: cada consulta
 * filtra por su userId o por los canales que tiene activos en el Radar.
 */

export interface BotButton {
  text: string;
  /** Link que abre, o comando que ejecuta el botón (callback_data, máx. 64 bytes). */
  url?: string;
  data?: string;
}
export interface BotReply {
  html: string;
  buttons?: BotButton[][];
}

export const escHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const link = (url: string | null | undefined, text: string) => (url && /^https?:\/\//i.test(url) ? `<a href="${escHtml(storeHref(url))}">${escHtml(text)}</a>` : escHtml(text));
const short = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);
const base = (appUrl: string) => appUrl.replace(/\/+$/, "");
/** Telegram rechaza botones con links que no sean públicos (http://localhost en desarrollo). */
const urlButton = (text: string, url: string): BotButton[][] => (/^https:\/\//.test(url) ? [[{ text, url }]] : []);

/** Texto escrito por la persona, sin caracteres raros y acotado. */
export const cleanTerm = (s: string, max = 40) => s.replace(/[<>{}"`\\\n\r]/g, " ").replace(/\s+/g, " ").trim().slice(0, max).trim();
/** `%` y `_` son comodines en ilike: se buscan literales. */
const like = (term: string) => `%${term.replace(/[\\%_]/g, "\\$&")}%`;

/** Une bloques sin pasar el máximo de Telegram (4096) y sin cortar una etiqueta HTML por la mitad. */
export function joinBlocks(blocks: string[], sep = "\n\n", max = 3900): string {
  let out = "";
  for (const b of blocks) {
    if (out && out.length + sep.length + b.length > max) return `${out}${sep}…`;
    out += (out ? sep : "") + b;
  }
  return out;
}

export function agoText(d: Date, now = Date.now()): string {
  const min = Math.max(0, Math.round((now - d.getTime()) / 60_000));
  if (min < 60) return `hace ${Math.max(1, min)} min`;
  const h = Math.round(min / 60);
  return h < 24 ? `hace ${h} h` : `hace ${Math.round(h / 24)} d`;
}

/** Botón que ejecuta la búsqueda en internet; sin botón si el nombre no cabe en callback_data (64 bytes). */
export function huntButton(term: string): BotButton[][] {
  const data = `buscar:${term}`;
  return term && Buffer.byteLength(data) <= 64 ? [[{ text: `🔎 Buscar "${short(term, 25)}" en internet`, data }]] : [];
}

export const BOT_COMMANDS = [
  { command: "lista", description: "Lo que sigues y su mejor precio" },
  { command: "ofertas", description: "Últimas ofertas del Radar para ti" },
  { command: "conviene", description: "¿Es buen precio? (ej: /conviene freidora oster 5 l a 34.990)" },
  { command: "compras", description: "Lista de compras y dónde conviene (ej: /compras 2 leche 1 litro, arroz)" },
  { command: "avisos", description: "Lo que me pediste vigilar (ej: avísame si sale una freidora bajo 40.000)" },
  { command: "bloquear", description: "Palabras que no quieres ver en las ofertas (ej: /bloquear peluche, mousepad)" },
  { command: "gustos", description: "Elegir qué ofertas te interesan" },
  { command: "cupones", description: "Cupones recientes (ej: /cupones paris)" },
  { command: "buscar", description: "Buscar cupones en internet (ej: /buscar paris)" },
  { command: "tarjetas", description: "BIN con descuento bancario (ej: /tarjetas santander)" },
  { command: "diario", description: "Encender o apagar la búsqueda diaria de cupones" },
  { command: "pausa", description: "Dejar de recibir avisos por ahora" },
  { command: "reanudar", description: "Volver a recibir avisos" },
  { command: "clave", description: "Contraseña temporal para entrar a la app" },
  { command: "ayuda", description: "Qué puedo hacer" },
];

export function helpReply(appUrl: string): BotReply {
  return {
    html: [
      "👋 <b>Esto puedo hacer:</b>",
      "",
      "🔗 Pégame el link de un producto (o reenvíame una oferta) y lo sigo.",
      "🤔 Reenvíame una oferta o pregúntame <i>¿conviene la freidora Oster 5 L a 34.990?</i>",
      "🔔 Pídeme algo: <i>avísame si sale una freidora bajo 40.000</i>, y vigilo todos tus grupos.",
      "🚫 Dime lo que no quieres: <i>no quiero ver peluches</i>, y dejo de mandarlo.",
      "🏬 Escríbeme una tienda o producto, por ejemplo <i>paris</i>, y te muestro lo que tengo.",
      "",
      ...BOT_COMMANDS.filter((c) => c.command !== "ayuda").map((c) => `/${c.command} · ${escHtml(c.description)}`),
    ].join("\n"),
    buttons: [
      [
        { text: "📋 Mi lista", data: "lista" },
        { text: "🔥 Ofertas", data: "ofertas" },
      ],
      [
        { text: "🎟️ Cupones", data: "cupones" },
        { text: "💳 Tarjetas", data: "tarjetas" },
      ],
      [{ text: "🎯 Elegir qué ofertas me interesan", data: "gustos" }],
      ...urlButton("Abrir la app", base(appUrl)),
    ],
  };
}

// ─── /lista ──────────────────────────────────────────────────────────────────

const LIST_MAX = 15;

export async function listReply(db: Database, userId: string, appUrl: string, term = ""): Promise<BotReply & { count: number }> {
  const rows = (await db.execute(sql`
    select p.id, p.canonical_name as name, w.target_price, b.store, b.price, b.available, count(*) over ()::int as total
    from watches w
    join products p on p.id = w.product_id
    left join lateral (
      select s.name as store, least(l.price_offer, l.price_normal) as price,
             l.stock_status not in ('out_of_stock', 'discontinued') as available
      from watch_listings wl
      join listings l on l.id = wl.listing_id and l.status = 'active'
      join stores s on s.id = l.store_id
      where wl.watch_id = w.id and wl.enabled and least(l.price_offer, l.price_normal) is not null
      order by available desc, price
      limit 1
    ) b on true
    where w.user_id = ${userId} and w.active ${term ? sql`and p.canonical_name ilike ${like(term)}` : sql``}
    order by w.created_at desc
    limit ${LIST_MAX}
  `)) as unknown as { id: string; name: string; target_price: number | null; store: string | null; price: number | null; available: boolean | null; total: number }[];
  const total = rows[0]?.total ?? 0;
  if (!total)
    return { count: 0, html: term ? `No sigues nada que diga "${escHtml(term)}".` : "Todavía no sigues productos. Pégame el link de uno y lo empiezo a seguir." };
  const blocks = rows.map((r) => {
    const name = link(`${base(appUrl)}/producto/${r.id}`, short(r.name.replace(/^Pendiente:\s*/, ""), 70));
    if (r.price == null) return `• ${name}\n   ⏳ sin precio todavía`;
    const target = r.target_price ? (r.price <= r.target_price ? " · 🎯 bajo tu objetivo" : ` · objetivo ${formatCLP(r.target_price)}`) : "";
    return `• ${name}\n   <b>${formatCLP(r.price)}</b> en ${escHtml(r.store ?? "")}${r.available ? "" : " (sin stock)"}${target}`;
  });
  const title = term ? `📋 <b>Sigues ${total} con "${escHtml(term)}"</b>` : `📋 <b>Sigues ${total} ${total === 1 ? "producto" : "productos"}</b>`;
  const more = total > rows.length ? [`<i>Muestro los ${rows.length} más recientes.</i>`] : [];
  return { count: total, html: joinBlocks([title, ...blocks, ...more]), buttons: urlButton("Ver todo en la app", base(appUrl)) };
}

// ─── Radar: /ofertas, /cupones, /tarjetas ────────────────────────────────────

export async function dealsReply(db: Database, userId: string, appUrl: string): Promise<BotReply> {
  const profile = await db.query.profiles.findFirst({ where: eq(schema.profiles.id, userId) });
  const found = await db
    .select({ post: schema.dealPosts, ch: schema.dealChannels, match: schema.dealMatches })
    .from(schema.dealMatches)
    .innerJoin(schema.dealPosts, eq(schema.dealPosts.id, schema.dealMatches.postId))
    .innerJoin(schema.dealChannels, eq(schema.dealChannels.id, schema.dealPosts.channelId))
    .where(and(eq(schema.dealMatches.userId, userId), gte(schema.dealPosts.postedAt, new Date(Date.now() - 48 * 3_600_000))))
    .orderBy(desc(schema.dealPosts.postedAt))
    .limit(80);
  // Sin repetidas, sin lo que marcó con 👎 y con los filtros de hoy (lo que sigue no se filtra).
  const shown: DealId[] = [];
  const rows = found
    .filter(({ post, match }) => match.vote !== -1 && !post.flags.includes(SOLD_OUT) && (match.productIds.length > 0 || !blockedByFilters(post.text, filtersOf(profile)).blocked))
    .filter(({ post }) => {
      const id = dealId({ ...post, storeLinks: post.storeLinks as { url: string }[] });
      if (isRepeatDeal(id, shown)) return false;
      shown.push(id);
      return true;
    })
    .slice(0, 8);
  if (!rows.length) return { html: "🔥 Sin ofertas para ti en los últimos 2 días. Con /gustos eliges qué te interesa.", buttons: urlButton("Abrir Radar", `${base(appUrl)}/radar`) };
  const blocks = rows.map(({ post, ch }) => {
    const stores = post.storeLinks as { url: string; storeName: string }[];
    const store = stores[0]?.storeName ?? detectStore(post.text, post.links);
    const card = dealCard({ text: post.text, previewTitle: post.previewTitle, links: [...stores.map((l) => l.url), ...post.links], store });
    const title = card.title || post.text.replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim() || "Oferta";
    const price = card.now ? `<b>${formatCLP(card.now)}</b>${card.pct ? ` (−${card.pct}%)` : ""}` : post.discountPct ? `−${post.discountPct}%` : "";
    const buy = stores[0]?.url ?? buyLinks(post.links, [])[0];
    const msg = originalMessageUrl(ch, post.externalId);
    return [
      `• ${escHtml(short(title, 90))}`,
      `   ${[price, store && escHtml(store), agoText(post.postedAt), buy && link(buy, "comprar"), msg && link(msg, "mensaje")].filter(Boolean).join(" · ")}`,
    ].join("\n");
  });
  return { html: joinBlocks(["🔥 <b>Últimas ofertas para ti</b>", ...blocks]), buttons: urlButton("Abrir Radar", `${base(appUrl)}/radar`) };
}

async function activeChannels(db: Database, userId: string): Promise<string[]> {
  const subs = await db
    .select({ id: schema.dealSubscriptions.channelId })
    .from(schema.dealSubscriptions)
    .where(and(eq(schema.dealSubscriptions.userId, userId), eq(schema.dealSubscriptions.enabled, true)));
  return subs.map((s) => s.id);
}

const matches = (term: string, cols: AnyColumn[]) => (term ? or(...cols.map((c) => sql`${c} ilike ${like(term)}`)) : undefined);

export async function couponsReply(db: Database, userId: string, appUrl: string, term = ""): Promise<BotReply & { count: number }> {
  const ids = await activeChannels(db, userId);
  const found = ids.length
    ? await db
        .select({ c: schema.dealCoupons, ch: schema.dealChannels, ext: schema.dealPosts.externalId })
        .from(schema.dealCoupons)
        .innerJoin(schema.dealChannels, eq(schema.dealChannels.id, schema.dealCoupons.channelId))
        .leftJoin(schema.dealPosts, eq(schema.dealPosts.id, schema.dealCoupons.postId))
        .where(
          and(
            inArray(schema.dealCoupons.channelId, ids),
            isNull(schema.dealCoupons.expiredAt),
            gte(schema.dealCoupons.lastSeenAt, new Date(Date.now() - COUPON_FRESH_DAYS * 86_400_000)),
            matches(term, [schema.dealCoupons.code, schema.dealCoupons.store, schema.dealCoupons.benefit]),
          ),
        )
        .orderBy(desc(schema.dealCoupons.lastSeenAt))
        .limit(40)
    : [];
  // "/cupones paris" no es "L'Oréal Paris".
  const rows = found.filter(({ c }) => !term || !onlyAsBrand(`${c.store ?? ""} ${c.benefit ?? ""}`, term)).slice(0, 12);
  const buttons = [...huntButton(term), ...urlButton("Ver cupones en la app", `${base(appUrl)}/cupones`)];
  if (!rows.length)
    return {
      count: 0,
      html: `🎟️ No hay cupones ${term ? `de "${escHtml(term)}" ` : ""}en tus canales en los últimos ${COUPON_FRESH_DAYS} días.${term ? "" : "\nPrueba /buscar y el nombre de una tienda."}`,
      buttons,
    };
  const blocks = rows.map(({ c, ch, ext }) => {
    const msg = ext ? originalMessageUrl(ch, ext) : undefined;
    const info = [c.store && escHtml(c.store), c.benefit && escHtml(short(c.benefit, 80)), c.minPurchase && `mín. ${formatCLP(c.minPurchase)}`].filter(Boolean).join(" · ");
    return `<code>${escHtml(c.code)}</code>${info ? ` · ${info}` : ""}\n   ${agoText(c.lastSeenAt)}${msg ? ` · ${link(msg, "mensaje")}` : ""}`;
  });
  return { count: rows.length, html: joinBlocks([`🎟️ <b>Cupones${term ? ` de "${escHtml(term)}"` : " recientes"}</b> (toca el código para copiarlo)`, ...blocks]), buttons };
}

export async function binsReply(db: Database, userId: string, appUrl: string, term = ""): Promise<BotReply> {
  const ids = await activeChannels(db, userId);
  const rows = ids.length
    ? await db
        .select()
        .from(schema.dealBins)
        .where(
          and(
            inArray(schema.dealBins.channelId, ids),
            gte(schema.dealBins.lastSeenAt, new Date(Date.now() - 30 * 86_400_000)),
            matches(term, [schema.dealBins.bank, schema.dealBins.benefit]),
          ),
        )
        .orderBy(desc(schema.dealBins.lastSeenAt))
        .limit(40)
    : [];
  const buttons = urlButton("Comprobar mi tarjeta en la app", `${base(appUrl)}/cupones/tarjetas`);
  if (!rows.length) return { html: `💳 No hay BIN ${term ? `de "${escHtml(term)}" ` : ""}publicados en tus canales en los últimos 30 días.`, buttons };
  // Una campaña suele traer varios BIN: se juntan los del mismo banco y beneficio.
  const groups = new Map<string, typeof rows>();
  for (const r of rows) {
    const key = `${r.bank}|${r.benefit}|${r.cardType}|${r.cardTier}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const blocks = [...groups.values()].map((g) => {
    const f = g[0]!;
    const head = [f.bank ?? "Banco sin identificar", CARD_TYPES[f.cardType as CardType], CARD_TIERS[f.cardTier as CardTier]].filter(Boolean).join(" · ");
    return `<b>${escHtml(head)}</b> · ${agoText(f.lastSeenAt)}\n${f.benefit ? `${escHtml(short(f.benefit, 120))}\n` : ""}${g.map((r) => `<code>${escHtml(r.bin)}</code>${r.groupYes + r.groupNo ? ` (en el grupo: 👍 ${r.groupYes} · 👎 ${r.groupNo})` : ""}`).join(" ")}`;
  });
  return {
    html: joinBlocks([`💳 <b>Tarjetas con descuento</b> (6 primeros dígitos)`, ...blocks, "<i>Compara en la app; no me escribas el número de tu tarjeta.</i>"]),
    buttons,
  };
}

// ─── Texto libre ("paris", "zapatillas") ─────────────────────────────────────

export async function searchReply(db: Database, userId: string, appUrl: string, term: string): Promise<BotReply> {
  const [list, coupons] = await Promise.all([listReply(db, userId, appUrl, term), couponsReply(db, userId, appUrl, term)]);
  if (!list.count && !coupons.count)
    return { html: `No tengo nada de "${escHtml(term)}" en tu lista ni en los cupones de tus canales.\nPuedo buscar cupones en internet, o escribe /ayuda.`, buttons: huntButton(term) };
  const parts = [list.count ? list.html : "", coupons.count ? coupons.html : ""].filter(Boolean);
  // Si juntos no caben en un mensaje, va la lista y los cupones quedan a un comando.
  const all = parts.join("\n\n");
  return { html: all.length <= 4000 ? all : `${parts[0]}\n\n🎟️ También hay cupones: /cupones`, buttons: huntButton(term) };
}

// ─── ¿Conviene? ──────────────────────────────────────────────────────────────

const LEVEL = { si: "✅", espera: "⏳", no: "❌", nose: "🤷" } as const;

export function judgeReplyFrom(j: Judged, coupons: StoreCoupon[], appUrl: string): BotReply {
  const coupon = j.title && j.store ? couponFor({ title: j.title, price: j.price, store: j.store }, coupons) : undefined;
  const others = j.others.filter((o) => o.url !== j.cheaper?.url && (!j.price || o.price >= j.price * 0.5)).slice(0, 3);
  const live = j.history?.live;
  const lines = [
    j.title ? `<b>${escHtml(short(j.title, 100))}</b>${j.price ? `\n💰 ${formatCLP(j.price)}${j.store ? ` en ${escHtml(j.store)}` : ""}` : ""}` : "",
    `${LEVEL[j.level]} ${escHtml(j.headline)}${j.cheaper ? ` ${link(j.cheaper.url, "Ver")}` : ""}`,
    live && (!j.price || live.price < j.price * 0.99) ? `🔥 En tus canales, ${agoText(new Date(live.postedAt))}: <b>${formatCLP(live.price)}</b>${live.store ? ` en ${escHtml(live.store)}` : ""} · ${link(live.url, "ver oferta")}` : "",
    others.length ? `Otras tiendas:\n${others.map((o) => `• ${escHtml(o.store)}: ${formatCLP(o.price)} · ${link(o.url, "ver")}`).join("\n")}` : "",
    coupon ? `🎟️ Puede servir en ${escHtml(coupon.store)}: <code>${escHtml(coupon.code)}</code>${coupon.benefit ? ` · ${escHtml(short(coupon.benefit, 80))}` : ""}` : "",
  ].filter(Boolean);
  return {
    html: lines.join("\n\n"),
    buttons: j.title ? urlButton("Comparar en la app", `${base(appUrl)}/buscar?q=${encodeURIComponent(j.title.split(/\s+/).slice(0, 8).join(" "))}`) : undefined,
  };
}

export async function judgeReply(db: Database, userId: string, appUrl: string, input: { text: string; urls: string[]; price?: number; title?: string }): Promise<BotReply> {
  if (!(await takeRateLimit(db, `conviene:${userId}`, 40, 86_400))) return { html: "Llegaste al máximo de 40 consultas por hoy. Mañana seguimos." };
  const [j, coupons] = await Promise.all([judgeDeal(db, userId, input), activeCoupons(db, userId).catch(() => [])]);
  return judgeReplyFrom(j, coupons, appUrl);
}

// ─── Lista de compras ────────────────────────────────────────────────────────

/** "/compras 2 leche, arroz" agrega y compara; "/compras" solo compara. */
export async function shoppingReply(db: Database, userId: string, appUrl: string, text: string, onStart: () => Promise<void>): Promise<BotReply> {
  const note = text ? await addShopping(db, userId, text) : undefined;
  const items = await listShopping(db, userId);
  const buttons = urlButton("Abrir mi lista", `${base(appUrl)}/listas/compras`);
  if (!items.length) return { html: "🛒 Tu lista está vacía. Escríbeme, por ejemplo:\n<code>/compras 2 leche descremada 1 litro, arroz, pañales</code>", buttons };
  await onStart();
  const { summary: s, failed } = await compareShopping(items, shoppingLookup(db));
  const top = s.stores[0];
  const lines = [
    `🛒 <b>${items.length === 1 ? "1 cosa" : `${items.length} cosas`} en tu lista</b>${note?.bad.length ? `\nNo entendí: ${escHtml(note.bad.join(", "))}` : ""}${note?.full ? "\nLa lista llegó a su máximo." : ""}`,
    ...(top ? [s.stores.map((t, i) => `${i ? "•" : "🏆"} ${escHtml(groceryName(t.store))}: <b>${formatCLP(t.total)}</b> (${t.found} de ${items.length})${t.versusTop && t.versusTop.diff < 0 ? `\n   por las mismas ${t.versusTop.items}, ${formatCLP(-t.versusTop.diff)} menos` : ""}`).join("\n")] : ["No encontré ninguna de esas cosas."]),
    ...(top && s.splitSaves > 0 ? [`Repartiendo la compra entre tiendas ahorras <b>${formatCLP(s.splitSaves)}</b> más.`] : []),
    ...(s.nowhere.length ? [`No encontré: ${escHtml(s.nowhere.join(", "))}`] : []),
    ...(failed.length ? [`<i>No respondió: ${escHtml(failed.map(groceryName).join(", "))}</i>`] : []),
  ];
  return { html: lines.join("\n\n"), buttons };
}

// ─── Pedidos: "avísame si sale una freidora bajo 40.000" ─────────────────────

export async function requestReply(db: Database, userId: string, q: DealRequest): Promise<BotReply> {
  const row = await addRequest(db, userId, q);
  if (!row) return { html: `Ya tienes ${REQUESTS_MAX} pedidos. Quita alguno con /avisos.` };
  const now = await recentForRequest(db, userId, q);
  const blocks = now.map((d) => {
    const buy = (d.storeLinks as { url: string }[])[0]?.url ?? buyLinks(d.links, [])[0];
    return `• ${escHtml(short(d.title!, 90))}\n   ${[d.price && `<b>${formatCLP(d.price)}</b>`, d.store && escHtml(d.store), agoText(d.postedAt), buy && link(buy, "comprar")].filter(Boolean).join(" · ")}`;
  });
  return {
    html: joinBlocks([
      `🔔 Listo, vigilo <b>${escHtml(requestText(row))}</b> en todos tus grupos y te escribo apenas aparezca.`,
      ...(blocks.length ? ["<b>Ya salió en los últimos 2 días:</b>", ...blocks] : []),
    ]),
    buttons: [[{ text: "❌ Quitar este aviso", data: `quitar:${row.id}` }]],
  };
}

export async function requestsReply(db: Database, userId: string): Promise<BotReply> {
  const rows = await listRequests(db, userId);
  if (!rows.length) return { html: "🔔 No me has pedido nada todavía. Escríbeme, por ejemplo:\n<i>avísame si sale una freidora bajo 40.000</i>" };
  return {
    html: `🔔 <b>Vigilo ${rows.length === 1 ? "esto" : `estas ${rows.length} cosas`} en tus grupos</b>\n\n${rows.map((r) => `• ${escHtml(requestText(r))}`).join("\n")}\n\nToca una para quitarla.`,
    buttons: rows.map((r) => [{ text: `❌ ${short(requestText(r), 40)}`, data: `quitar:${r.id}` }]),
  };
}

export async function dropRequestReply(db: Database, userId: string, id: string): Promise<BotReply | null> {
  const name = /^\d{1,15}$/.test(id) ? await removeRequest(db, userId, Number(id)) : undefined;
  return { html: name ? `Listo, ya no vigilo <b>${escHtml(name)}</b>.` : "Ese aviso ya no estaba." };
}

// ─── /buscar (internet) ──────────────────────────────────────────────────────

const dayMonth = (d: string) => `${Number(d.slice(8, 10))}/${Number(d.slice(5, 7))}`;

/** Resultado de una búsqueda para leer en el chat: de qué tienda es, qué da cada descuento, en qué aplica y hasta cuándo. */
export function huntReplyFrom(items: HuntItem[], term: string, url: string, done: boolean, today = chileToday(), product = ""): BotReply {
  const all = mergeHunt(items, today).filter((c) => c.status !== "vencido");
  // Los de hace más de una semana no se mandan: casi nunca funcionan. En la app quedan como dudosos.
  const coupons = all.filter((c) => !isStaleCoupon(c, today));
  const old = all.length - coupons.length;
  const { usable, services } = splitServices(mergePromos(items, today), product);
  const live = (p: HuntPromo) => p.status === "vigente" || p.status === "proxima";
  const promos = usable.filter(live);
  const store = escHtml(huntStoreName(term, items));
  const what = product && product !== term ? ` (buscaste “${escHtml(product)}”)` : "";
  const source = (sources: HuntSource[]) => {
    const s = sources.find(isBankPage) ?? sources.find((x) => x.url && /^https?:/i.test(x.url));
    return s && link(s.url, isBankPage(s) ? "página del banco" : "ver fuente");
  };
  const line = (head: string, info: (string | undefined | false)[]) => [head, info.filter(Boolean).join(" · ")].filter(Boolean).join("\n");
  const more = (n: number) => (n > 0 ? [`Y ${n} más en la app.`] : []);
  const blocks = [
    ...(coupons.length
      ? [
          "🎟️ <b>Códigos</b> (tócalos para copiarlos)",
          ...coupons.slice(0, 6).map((c) => {
            const benefit = cleanBenefit(c.benefit);
            return line(`• <code>${escHtml(c.code)}</code>${benefit ? `: ${escHtml(short(benefit, 90))}` : ""}`, [
              isConfirmed(c) ? "A alguien le funcionó" : c.status === "dudoso" ? "Dudoso" : "Sin confirmar",
              c.validUntil && `hasta el ${dayMonth(c.validUntil)}`,
              source(c.sources),
            ]);
          }),
          ...more(coupons.length - 6),
        ]
      : []),
    ...(promos.length
      ? [
          "💳 <b>Pagando con tarjeta o convenio</b>",
          ...promos.slice(0, 6).map((p) =>
            line(`• <b>${escHtml(p.bank)}</b>: ${escHtml(short(p.benefit, 90))}`, [
              p.applies ? escHtml(p.applies) : /%|\$/.test(p.benefit) && "No dice en qué aplica",
              p.status === "proxima" && p.validFrom && `desde el ${dayMonth(p.validFrom)}`,
              p.validUntil && `hasta el ${dayMonth(p.validUntil)}`,
              source(p.sources),
            ]),
          ),
          ...more(promos.length - 6),
        ]
      : []),
  ];
  const found = blocks.length > 0;
  blocks.unshift(found ? `<b>Descuentos en ${store}</b>${what}` : `No encontré descuentos vigentes en <b>${store}</b>${what}.`);
  const apart = services.filter(live).length;
  if (apart) blocks.push(`Hay ${apart} más solo para servicios: no ${apart === 1 ? "sirve" : "sirven"} para comprar “${escHtml(product)}”.`);
  if (old) blocks.push(`<i>Dejé fuera ${old === 1 ? "1 código" : `${old} códigos`} de hace más de una semana o sin fecha.</i>`);
  if (found) blocks.push("<i>Confírmalos antes de pagar.</i>");
  if (!done) blocks.push("<i>Sigo revisando Telegram y otras fuentes: te escribo si aparece algo más.</i>");
  return { html: joinBlocks(blocks), buttons: urlButton("Ver detalle en la app", url) };
}

/** Busca en internet y devuelve el resultado. Comparte el tope diario con la web. `onStart` avisa que empezó. */
export async function huntReply(db: Database, userId: string, appUrl: string, term: string, onStart: () => Promise<void>, budgetMs = 48_000): Promise<BotReply> {
  if (!term) return { html: "Dime la tienda, por ejemplo: <code>/buscar paris</code>" };
  const profile = await db.query.profiles.findFirst({ where: eq(schema.profiles.id, userId), columns: { pauseAi: true } });
  if (profile?.pauseAi) return { html: "La IA está en pausa. Puedes reanudarla en la app: Ajustes → Pausas." };
  if (!(await takeRateLimit(db, `coupon-hunt:${userId}`, HUNTS_PER_DAY, 86_400))) return { html: `Llegaste al máximo de ${HUNTS_PER_DAY} búsquedas por día. Mañana puedes seguir.` };
  const started = Date.now();
  await onStart();
  const id = await createHunt(db, userId, term, undefined, { notify: true });
  await runWebHunt(db, id, { ifNoAi: "wait", budgetMs: budgetMs - (Date.now() - started) });
  const hunt = await getHunt(db, userId, id);
  const items = (hunt?.candidates ?? []) as HuntItem[];
  const open = ["pending", "running"];
  const done = !open.includes(hunt?.webStatus ?? "") && !open.includes(hunt?.telegramStatus ?? "");
  // Lo que ya se muestra aquí no se repite en el aviso final.
  await db.update(schema.couponHunts).set({ sentCodes: mergeHunt(items, chileToday()).map((c) => c.code) }).where(eq(schema.couponHunts.id, id));
  return huntReplyFrom(items, term, huntUrl(appUrl, id), done);
}

const huntUrl = (appUrl: string, id: string) => `${base(appUrl)}/cupones/buscar?id=${id}`;

/**
 * Aviso de una búsqueda que terminó en segundo plano. null = no hay nada que valga la pena decir.
 * - Pedida en el chat: solo códigos que no se habían mostrado.
 * - Pedida en la web: el resultado completo.
 * - Diaria: solo códigos vigentes, confiables y que no salieron en otra búsqueda.
 */
export async function finishedHuntReply(db: Database, hunt: typeof schema.couponHunts.$inferSelect, appUrl: string): Promise<BotReply | null> {
  const today = chileToday();
  const items = hunt.candidates as HuntItem[];
  const term = hunt.store || hunt.extra || "todas las tiendas";
  if (!hunt.auto && !hunt.sentCodes.length) return huntReplyFrom(items, term, huntUrl(appUrl, hunt.id), true, today, hunt.extra ?? "");
  const known = hunt.auto ? await knownCodes(db, hunt.userId, hunt.id) : new Set(hunt.sentCodes);
  const fresh = new Set(
    mergeHunt(items, today)
      .filter((c) => !known.has(c.code) && c.status !== "vencido" && !isStaleCoupon(c, today) && (!hunt.auto || (c.status === "vigente" && c.confidence !== "baja")))
      .map((c) => c.code),
  );
  if (!fresh.size) return null;
  const r = huntReplyFrom(items.filter((x) => "code" in x && fresh.has(x.code)), term, huntUrl(appUrl, hunt.id), true, today);
  const intro = hunt.auto ? `🗓️ Cupones nuevos en ${escHtml(term)}, una tienda que sigues.` : "Terminé de revisar todo y apareció algo más:";
  return { html: `${intro}\n\n${r.html}${hunt.auto ? "\n\n<i>Para no recibir esto: /diario</i>" : ""}`, buttons: r.buttons };
}

/** Enciende o apaga la búsqueda diaria de cupones. */
export async function dailyReply(db: Database, userId: string): Promise<BotReply> {
  const [p] = await db
    .update(schema.profiles)
    .set({ autoCoupons: sql`not ${schema.profiles.autoCoupons}` })
    .where(eq(schema.profiles.id, userId))
    .returning({ on: schema.profiles.autoCoupons });
  return {
    html: p?.on
      ? "🗓️ Búsqueda diaria encendida: cada día reviso una de las tiendas que sigues y te escribo solo si hay un cupón nuevo y confiable."
      : "🗓️ Búsqueda diaria apagada. La enciendes de nuevo con /diario.",
  };
}

// ─── Gustos: /gustos y los botones 👍 / 👎 ───────────────────────────────────

const isCategory = (c: string): c is DealCategory => (DEAL_CATEGORY_IDS as string[]).includes(c);

/** Botones de categorías: marcada = "solo avísame de esto". */
export async function tasteReply(db: Database, userId: string): Promise<BotReply> {
  const p = await db.query.profiles.findFirst({ where: eq(schema.profiles.id, userId), columns: { radarCatsInclude: true, radarCatsExclude: true } });
  const on = new Set(p?.radarCatsInclude ?? []);
  const off = new Set(p?.radarCatsExclude ?? []);
  const all = DEAL_CATEGORY_IDS.map((c) => ({ text: `${on.has(c) ? "✅" : off.has(c) ? "🚫" : "▫️"} ${DEAL_CATEGORIES[c].label}`, data: `gusto:${c}` }));
  const rows: BotButton[][] = [];
  for (let i = 0; i < all.length; i += 2) rows.push(all.slice(i, i + 2));
  return {
    html: [
      "🎯 <b>¿Qué ofertas te sirven?</b>",
      "Toca las categorías que te interesan (✅). Desde ahí solo te aviso de esas.",
      "",
      "Sin ninguna marcada, te aviso de todo menos lo que está en 🚫.",
      "Los productos que sigues y tus palabras te llegan siempre.",
    ].join("\n"),
    buttons: rows,
  };
}

export async function toggleTaste(db: Database, userId: string, cat: string): Promise<void> {
  if (!isCategory(cat)) return;
  // En una sola instrucción: dos toques seguidos no se pisan.
  await db
    .update(schema.profiles)
    .set({
      radarCatsInclude: sql`case when ${cat} = any(${schema.profiles.radarCatsInclude}) then array_remove(${schema.profiles.radarCatsInclude}, ${cat}) else array_append(${schema.profiles.radarCatsInclude}, ${cat}) end`,
      radarCatsExclude: sql`array_remove(${schema.profiles.radarCatsExclude}, ${cat})`,
    })
    .where(eq(schema.profiles.id, userId));
}

/** 👍 / 👎 en un aviso. Solo sobre ofertas que se le avisaron a esta persona. */
export async function voteReply(db: Database, userId: string, postId: string, vote: 1 | -1): Promise<BotReply | null> {
  if (!/^\d{1,15}$/.test(postId)) return null;
  const id = Number(postId);
  const rows = await db
    .update(schema.dealMatches)
    .set({ vote })
    .where(and(eq(schema.dealMatches.userId, userId), eq(schema.dealMatches.postId, id)))
    .returning({ postId: schema.dealMatches.postId });
  if (!rows.length) return null;
  if (vote > 0) return { html: "👍 Anotado: te mostraré más como esa." };
  const post = await db.query.dealPosts.findFirst({ where: eq(schema.dealPosts.id, id) });
  const card = post ? dealCard({ text: post.text, previewTitle: post.previewTitle, links: post.links }) : undefined;
  const ch = post ? await db.query.dealChannels.findFirst({ where: eq(schema.dealChannels.id, post.channelId) }) : undefined;
  const options = post ? muteOptions(card?.title || post.text.slice(0, 200)) : [];
  const fits = (b: BotButton) => Buffer.byteLength(b.data ?? "") <= 64;
  return {
    html: "👎 Anotado: menos como esa. ¿Quieres quitar algo del todo?\n\nSi es otra cosa, escríbeme, por ejemplo: <i>no quiero ver peluches</i>.",
    buttons: [
      ...options.map((o) => [{ text: `🚫 ${o.label}`, data: o.cat ? `nocat:${o.cat}` : `nopal:${o.words!.join(",")}` }]),
      ...(ch ? [[{ text: `🔕 Silenciar ${short(ch.title ?? ch.handle ?? "este canal", 30)}`, data: `nocanal:${id}` }]] : []),
      [{ text: "🎯 Elegir mis categorías", data: "gustos" }],
    ].filter((row) => row.every(fits)),
  };
}

const BLOCK_MAX = 40;

const blockButtons = (words: string[]): BotButton[][] =>
  words
    .map((w) => ({ text: `❌ ${w}`, data: `sipal:${w}` }))
    .filter((b) => Buffer.byteLength(b.data) <= 64)
    .reduce<BotButton[][]>((rows, b, i) => (i % 2 ? [...rows.slice(0, -1), [...rows.at(-1)!, b]] : [...rows, [b]]), []);

async function blockedWords(db: Database, userId: string): Promise<string[]> {
  const p = await db.query.profiles.findFirst({ where: eq(schema.profiles.id, userId), columns: { radarBlockWords: true } });
  return p?.radarBlockWords ?? [];
}

/** /bloquear sin palabras: muestra la lista, con un botón para volver a permitir cada una. */
async function blockListReply(db: Database, userId: string, intro = ""): Promise<BotReply> {
  const words = await blockedWords(db, userId);
  if (!words.length) return { html: `${intro}🚫 No tienes palabras bloqueadas. Escríbeme, por ejemplo:\n<code>/bloquear peluche, mousepad</code>` };
  return {
    html: `${intro}🚫 <b>No te muestro ofertas que digan:</b>\n${words.map(escHtml).join(", ")}\n\nToca una para volver a verla. Los productos que sigues llegan igual.`,
    buttons: blockButtons(words),
  };
}

/** Agrega palabras a la lista. Sin palabras, solo la muestra. */
export async function blockReply(db: Database, userId: string, asked: string[]): Promise<BotReply> {
  const words = asked.filter((w) => w.length >= 2);
  if (!words.length) return blockListReply(db, userId);
  for (const c of words.map(categoryNamed)) if (c) await db.update(schema.profiles).set({ radarCatsAlways: sql`array_remove(${schema.profiles.radarCatsAlways}, ${c})` }).where(eq(schema.profiles.id, userId));
  const have = await blockedWords(db, userId);
  // "mousepads" no se agrega si ya está "mousepad".
  const fresh = words.filter((w) => !containsAnyWord(w, have));
  const room = Math.max(0, BLOCK_MAX - have.length);
  const add = fresh.slice(0, room);
  const p = schema.profiles;
  // De a una y dentro de la base: dos mensajes seguidos no se pisan.
  for (const w of add) await db.update(p).set({ radarBlockWords: sql`array_append(array_remove(${p.radarBlockWords}, ${w}), ${w})` }).where(eq(p.id, userId));
  const say = [
    add.length ? `✅ Listo: no más ofertas con ${add.map((w) => `<b>${escHtml(w)}</b>`).join(", ")}.` : "",
    fresh.length < words.length ? "Las otras ya estaban bloqueadas." : "",
    add.length < fresh.length ? `Llegaste al máximo de ${BLOCK_MAX} palabras. Quita alguna para agregar más.` : "",
  ].filter(Boolean);
  if (!fresh.length) say.splice(0, say.length, "Ya la tenías bloqueada.");
  return blockListReply(db, userId, `${say.join(" ")}\n\n`);
}

/** Vuelve a permitir palabras. Vale en singular o plural ("peluche" quita "peluches"). */
export async function unblockReply(db: Database, userId: string, words: string[]): Promise<BotReply> {
  const p = schema.profiles;
  const gone = (await blockedWords(db, userId)).filter((have) => words.some((w) => w === have || (containsAnyWord(w, [have]) && containsAnyWord(have, [w]))));
  for (const w of gone) await db.update(p).set({ radarBlockWords: sql`array_remove(${p.radarBlockWords}, ${w})` }).where(eq(p.id, userId));
  // "/desbloquear perfumes": si no estaba bloqueada tal cual, toda la categoría pasa, aunque esté silenciada o el mensaje traiga otra palabra bloqueada.
  const cats = [...new Set((gone.length ? [] : words).map(categoryNamed).filter((c) => c !== undefined))];
  for (const c of cats)
    await db
      .update(p)
      .set({ radarCatsAlways: sql`array_append(array_remove(${p.radarCatsAlways}, ${c}), ${c})`, radarCatsExclude: sql`array_remove(${p.radarCatsExclude}, ${c})` })
      .where(eq(p.id, userId));
  const intro = cats.length ? `👍 Listo: te muestro siempre ${cats.map((c) => `<b>${DEAL_CATEGORIES[c].label}</b>`).join(", ")}, aunque digan una palabra bloqueada. Para quitarlo: /bloquear ${words[0]}.` : gone.length ? `👍 Vuelvo a mostrarte ofertas con ${gone.map((w) => `<b>${escHtml(w)}</b>`).join(", ")}.` : "Esa palabra no estaba bloqueada.";
  return blockListReply(db, userId, `${intro}\n\n`);
}

/** Enciende o apaga los avisos de lo que reenvían desde grupos privados. */
export async function forwardAlertsReply(db: Database, userId: string, on: boolean): Promise<BotReply> {
  await db.update(schema.profiles).set({ forwardAlerts: on }).where(eq(schema.profiles.id, userId));
  return on
    ? { html: "↪️ Listo: te aviso siempre que reenvíen una oferta desde un grupo privado." }
    : { html: "🔕 Ya no te aviso de todo lo reenviado. Lo que calce con tus gustos llega igual.", buttons: [[{ text: "↪️ Volver a avisarme", data: "reenv:on" }]] };
}

/** Enciende o apaga los avisos de cupones para lo que sigue. */
export async function couponAlertsReply(db: Database, userId: string, on: boolean): Promise<BotReply> {
  await db.update(schema.profiles).set({ couponAlerts: on }).where(eq(schema.profiles.id, userId));
  return on
    ? { html: "🎟️ Listo: te aviso cuando salga un cupón que sirva para algo que sigues." }
    : { html: "🔕 Ya no te aviso de cupones para lo que sigues. En Radar los puedes ver igual.", buttons: [[{ text: "🎟️ Volver a avisarme", data: "cupseg:on" }]] };
}

export async function muteReply(db: Database, userId: string, what: string, arg: string): Promise<BotReply | null> {
  const p = schema.profiles;
  if (what === "nocat" && isCategory(arg)) {
    await db
      .update(p)
      .set({ radarCatsExclude: sql`array_append(array_remove(${p.radarCatsExclude}, ${arg}), ${arg})`, radarCatsInclude: sql`array_remove(${p.radarCatsInclude}, ${arg})`, radarCatsAlways: sql`array_remove(${p.radarCatsAlways}, ${arg})` })
      .where(eq(p.id, userId));
    return { html: `🚫 Listo: nada más de ${DEAL_CATEGORIES[arg].label}. Se cambia en /gustos.` };
  }
  if (what === "reenv") return forwardAlertsReply(db, userId, arg !== "off");
  if (what === "cupseg") return couponAlertsReply(db, userId, arg !== "off");
  if (what === "nopal") return blockReply(db, userId, arg.split(",").map((w) => cleanTerm(w, 30).toLowerCase()));
  if (what === "sipal") return unblockReply(db, userId, [arg]);
  if (what === "nocanal" && /^\d{1,15}$/.test(arg)) {
    const post = await db.query.dealPosts.findFirst({ where: eq(schema.dealPosts.id, Number(arg)), columns: { channelId: true } });
    if (!post) return null;
    const done = await db
      .update(schema.dealSubscriptions)
      .set({ enabled: false })
      .where(and(eq(schema.dealSubscriptions.userId, userId), eq(schema.dealSubscriptions.channelId, post.channelId)))
      .returning({ id: schema.dealSubscriptions.channelId });
    return done.length ? { html: "🔕 Canal silenciado. Lo activas de nuevo en la página Radar." } : null;
  }
  return null;
}

// ─── Precio objetivo ─────────────────────────────────────────────────────────

/** "25.000", "$25000", "25 lucas", "25k", "25 mil" → 25000. Undefined si no es un precio razonable. */
export function parseTarget(text: string): number | undefined {
  const m = text.trim().match(/^\$?\s*(\d{1,3}(?:[.,]\d{3})+|\d{1,9})\s*(k|mil|lucas?|pesos|clp)?\.?$/i);
  if (!m) return undefined;
  const n = Number(m[1]!.replace(/[.,]/g, "")) * (/^(k|mil|lucas?)$/i.test(m[2] ?? "") ? 1000 : 1);
  return n >= 500 && n <= 100_000_000 ? n : undefined;
}

/** "avísame bajo 25.000", "avísame si baja de $25.000" (el texto no debe traer los links). */
export function targetInText(text: string): number | undefined {
  const m = text.match(/av[ií]sa(?:me)?\b[^\d$]{0,40}(\$?\s*\d[\d.,]*\s*(?:k|mil|lucas?)?)\b/i);
  return m ? parseTarget(m[1]!.replace(/[.,]\s*$/, "")) : undefined;
}

const PENDING_MS = 60 * 60_000;

export async function askTarget(db: Database, userId: string, productId: string): Promise<BotReply | null> {
  if (!/^[0-9a-f-]{36}$/i.test(productId)) return null;
  const watch = await db.query.watches.findFirst({ where: and(eq(schema.watches.userId, userId), eq(schema.watches.productId, productId)), columns: { id: true } });
  if (!watch) return null;
  await db.update(schema.profiles).set({ botPending: `target:${productId}:${Date.now()}` }).where(eq(schema.profiles.id, userId));
  return { html: "🎯 ¿Bajo qué precio te aviso? Escríbelo, por ejemplo: <i>25.000</i>" };
}

export async function setTarget(db: Database, userId: string, productId: string, price: number): Promise<BotReply> {
  const [watch] = await db
    .update(schema.watches)
    .set({ targetPrice: price })
    .where(and(eq(schema.watches.userId, userId), eq(schema.watches.productId, productId)))
    .returning({ id: schema.watches.id });
  if (!watch) return { html: "Ya no sigues ese producto." };
  await db.update(schema.watchListings).set({ targetArmed: true }).where(eq(schema.watchListings.watchId, watch.id));
  return { html: `🎯 Listo: te aviso cuando baje de ${formatCLP(price)}.` };
}

/** Respuesta a "¿bajo qué precio te aviso?". null = el mensaje no era eso. La pregunta vale una hora y una vez. */
export async function answerPending(db: Database, userId: string, pending: string | null, text: string): Promise<BotReply | null> {
  const m = pending?.match(/^target:([0-9a-f-]{36}):(\d+)$/i);
  if (!m || Date.now() - Number(m[2]) > PENDING_MS) return null;
  const price = parseTarget(text);
  if (!price) {
    if (/^\$?\s*[\d.,]+/.test(text.trim())) return { html: "No entendí ese precio. Escríbelo completo, por ejemplo: <i>25.000</i>" };
    return null;
  }
  await db.update(schema.profiles).set({ botPending: null }).where(eq(schema.profiles.id, userId));
  return setTarget(db, userId, m[1]!, price);
}

/** Pausa o reanuda los avisos (el mismo interruptor de Ajustes → Pausas). */
export async function pauseReply(db: Database, userId: string, paused: boolean): Promise<BotReply> {
  await db.update(schema.profiles).set({ pauseAlerts: paused }).where(eq(schema.profiles.id, userId));
  return paused
    ? { html: "⏸️ Avisos en pausa. Sigo revisando precios, pero no te escribo.", buttons: [[{ text: "▶️ Reanudar", data: "reanudar" }]] }
    : { html: "▶️ Listo, vuelvo a avisarte." };
}
