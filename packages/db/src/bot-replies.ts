import { chileToday, dealCard, detectStore, formatCLP, mergeHunt, mergePromos, type HuntItem } from "@rastreador/core";
import { and, desc, eq, gte, inArray, isNull, or, sql, type AnyColumn } from "drizzle-orm";
import type { Database } from "./client";
import { createHunt, getHunt, HUNTS_PER_DAY, runWebHunt } from "./coupon-hunt";
import { buyLinks, originalMessageUrl } from "./radar";
import * as schema from "./schema";
import { takeRateLimit } from "./track";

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
const link = (url: string | null | undefined, text: string) => (url && /^https?:\/\//i.test(url) ? `<a href="${escHtml(url)}">${escHtml(text)}</a>` : escHtml(text));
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
  { command: "cupones", description: "Cupones recientes (ej: /cupones paris)" },
  { command: "buscar", description: "Buscar cupones en internet (ej: /buscar paris)" },
  { command: "tarjetas", description: "BIN con descuento bancario (ej: /tarjetas santander)" },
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
  const rows = await db
    .select({ post: schema.dealPosts, ch: schema.dealChannels })
    .from(schema.dealMatches)
    .innerJoin(schema.dealPosts, eq(schema.dealPosts.id, schema.dealMatches.postId))
    .innerJoin(schema.dealChannels, eq(schema.dealChannels.id, schema.dealPosts.channelId))
    .where(and(eq(schema.dealMatches.userId, userId), gte(schema.dealPosts.postedAt, new Date(Date.now() - 48 * 3_600_000))))
    .orderBy(desc(schema.dealPosts.postedAt))
    .limit(8);
  if (!rows.length) return { html: "🔥 Sin ofertas para ti en los últimos 2 días. Puedes ajustar qué te aviso en la página Radar.", buttons: urlButton("Abrir Radar", `${base(appUrl)}/radar`) };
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
  const rows = ids.length
    ? await db
        .select({ c: schema.dealCoupons, ch: schema.dealChannels, ext: schema.dealPosts.externalId })
        .from(schema.dealCoupons)
        .innerJoin(schema.dealChannels, eq(schema.dealChannels.id, schema.dealCoupons.channelId))
        .leftJoin(schema.dealPosts, eq(schema.dealPosts.id, schema.dealCoupons.postId))
        .where(
          and(
            inArray(schema.dealCoupons.channelId, ids),
            isNull(schema.dealCoupons.expiredAt),
            gte(schema.dealCoupons.lastSeenAt, new Date(Date.now() - 14 * 86_400_000)),
            matches(term, [schema.dealCoupons.code, schema.dealCoupons.store, schema.dealCoupons.benefit]),
          ),
        )
        .orderBy(desc(schema.dealCoupons.lastSeenAt))
        .limit(12)
    : [];
  const buttons = [...huntButton(term), ...urlButton("Ver cupones en la app", `${base(appUrl)}/cupones`)];
  if (!rows.length)
    return {
      count: 0,
      html: `🎟️ No hay cupones ${term ? `de "${escHtml(term)}" ` : ""}en tus canales en los últimos 14 días.${term ? "" : "\nPrueba /buscar y el nombre de una tienda."}`,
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
            matches(term, [schema.dealBins.bank, schema.dealBins.store, schema.dealBins.benefit]),
          ),
        )
        .orderBy(desc(schema.dealBins.lastSeenAt))
        .limit(40)
    : [];
  const buttons = urlButton("Comprobar mi tarjeta en la app", `${base(appUrl)}/cupones`);
  if (!rows.length) return { html: `💳 No hay BIN ${term ? `de "${escHtml(term)}" ` : ""}publicados en tus canales en los últimos 30 días.`, buttons };
  // Una campaña suele traer varios BIN: se juntan los del mismo banco, tienda y beneficio.
  const groups = new Map<string, typeof rows>();
  for (const r of rows) {
    const key = `${r.bank}|${r.store}|${r.benefit}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const blocks = [...groups.values()].map((g) => {
    const f = g[0]!;
    const head = [f.bank ?? "Banco sin identificar", f.store].filter(Boolean).join(" · ");
    return `<b>${escHtml(head)}</b> · ${agoText(f.lastSeenAt)}\n${f.benefit ? `${escHtml(short(f.benefit, 120))}\n` : ""}${g.map((r) => `<code>${escHtml(r.bin)}</code>`).join(" ")}`;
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

// ─── /buscar (internet) ──────────────────────────────────────────────────────

export function huntReplyFrom(items: HuntItem[], term: string, url: string, done: boolean, today = chileToday()): BotReply {
  const coupons = mergeHunt(items, today).filter((c) => c.status !== "vencido");
  const promos = mergePromos(items, today).filter((p) => p.status === "vigente" || p.status === "proxima");
  const mark = { alta: "🟢", media: "🟡", baja: "⚪" } as const;
  const src = (sources: { url?: string }[]) => {
    const u = sources.find((s) => s.url)?.url;
    return u ? ` · ${link(u, "fuente")}` : "";
  };
  const blocks = [
    ...(coupons.length ? [`🎟️ <b>Cupones de "${escHtml(term)}"</b>`] : []),
    ...coupons.slice(0, 8).map((c) => {
      const info = [c.benefit && escHtml(short(c.benefit, 90)), c.validUntil && `hasta ${escHtml(c.validUntil)}`].filter(Boolean).join(" · ");
      return `${mark[c.confidence]} <code>${escHtml(c.code)}</code>${info ? ` · ${info}` : ""}${src(c.sources)}`;
    }),
    ...(promos.length ? ["💳 <b>Bancos y tarjetas</b>"] : []),
    ...promos.slice(0, 6).map((p) => `• <b>${escHtml(p.bank)}</b>: ${escHtml(short(p.benefit, 90))}${p.validUntil ? ` · hasta ${escHtml(p.validUntil)}` : ""}${src(p.sources)}`),
  ];
  if (!blocks.length) blocks.push(`No encontré cupones ni campañas vigentes de "${escHtml(term)}".`);
  else blocks.push("<i>Confianza: 🟢 alta, 🟡 media, ⚪ baja. No los pruebo en la caja de la tienda.</i>");
  if (!done) blocks.push("<i>Falta revisar algunas fuentes: lo que aparezca queda en la app en unos minutos.</i>");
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
  const id = await createHunt(db, userId, term);
  await runWebHunt(db, id, { ifNoAi: "wait", budgetMs: budgetMs - (Date.now() - started) });
  const hunt = await getHunt(db, userId, id);
  return huntReplyFrom((hunt?.candidates ?? []) as HuntItem[], term, `${base(appUrl)}/cupones/buscar?id=${id}`, hunt?.webStatus === "done");
}

/** Pausa o reanuda los avisos (el mismo interruptor de Ajustes → Pausas). */
export async function pauseReply(db: Database, userId: string, paused: boolean): Promise<BotReply> {
  await db.update(schema.profiles).set({ pauseAlerts: paused }).where(eq(schema.profiles.id, userId));
  return paused
    ? { html: "⏸️ Avisos en pausa. Sigo revisando precios, pero no te escribo.", buttons: [[{ text: "▶️ Reanudar", data: "reanudar" }]] }
    : { html: "▶️ Listo, vuelvo a avisarte." };
}
