import { foldText } from "../search";
import { binVerdict, CARD_TIERS, cardCategory, detectBank, type CardTier, type CardType } from "./bins";
import { extractCoupons } from "./coupons";
import { htmlToText, type RawPost } from "./index";

/*
 * Odum (odum.cl): foro chileno de ofertas. Publica un canal RSS por sección, solo con título y link; el cupón, la
 * tienda y el precio están en el primer mensaje del tema, que se lee sin cuenta. Aquí solo se interpreta el HTML.
 * No se guarda quién publicó. De las respuestas solo se toman los dígitos de tarjetas y, en dos temas largos, las ofertas.
 */

export const ODUM = {
  id: "f:odum",
  handle: "odum.cl",
  title: "Odum",
  feeds: [
    "https://odum.cl/comunidad/ofertas-bolsas-de-compras.243/index.rss",
    "https://odum.cl/comunidad/cupones-y-descuentosboletos-de-entrada.376/index.rss",
  ],
  /** Donde los moderadores mueven los temas que ya terminaron. El tema conserva su número. */
  endedFeeds: [
    "https://odum.cl/comunidad/ofertas-anteriores-y-reviewestrella.249/index.rss",
    "https://odum.cl/comunidad/cupones-y-descuentos-vencidos-boletos-de-entrada.397/index.rss",
  ],
  /** Tema donde la comunidad junta los 6 primeros dígitos de cada banco. */
  binsTopic: 40599,
  /** Temas de años con miles de respuestas: ahí se publican ofertas que no llegan a tener tema propio. Cada uno es una fuente aparte. */
  threads: [
    { id: "f:odum-delivery", handle: "odum.cl/29607", title: "Odum · Delivery", kind: "delivery", url: "https://odum.cl/tema/pedidosya-rappi-uber-eats.29607/" },
    { id: "f:odum-chat", handle: "odum.cl/28872", title: "Odum · Chat de ofertas", kind: "chat", url: "https://odum.cl/tema/el-chat-de-odum-ofertas-que-no-dan-para-tema-pedir-algo-y-mas.28872/" },
  ],
} as const;

/** ¿La fuente es el foro (o uno de sus temas), y no un canal de Telegram? */
export const isOdumHandle = (handle: string | null | undefined) => handle === ODUM.handle || !!handle?.startsWith(`${ODUM.handle}/`);

/** ¿Escribió "odum", "odum.cl" o un link del foro? */
export const isOdum = (input: string) => /^(?:(?:https?:\/\/)?(?:www\.)?odum\.cl(?:\/.*)?|odum)$/i.test(input.trim());

/** Link al mensaje original de un canal público de Telegram o de un tema de Odum. */
export function postUrl(handle: string, externalId: number): string {
  // En los temas largos el número es el de la respuesta.
  if (isOdumHandle(handle) && handle !== ODUM.handle) return `https://odum.cl/goto/post?id=${externalId}`;
  return handle === ODUM.handle ? `https://odum.cl/tema/${externalId}/` : `https://t.me/${handle}/${externalId}`;
}

export interface ForumTopic {
  id: number;
  title: string;
  url: string;
  /** Última respuesta. */
  at?: Date;
}

/** Temas del canal RSS. Los números crecen: un tema antiguo que alguien respondió conserva el suyo. */
export function parseForumFeed(xml: string): ForumTopic[] {
  const out: ForumTopic[] = [];
  for (const [, item] of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const title = htmlToText(item!.match(/<title>([\s\S]*?)<\/title>/)?.[1]?.replace(/^<!\[CDATA\[|\]\]>$/g, "") ?? "");
    const url = item!.match(/<link>\s*(https:\/\/odum\.cl\/tema\/[^<\s]+?)\s*<\/link>/)?.[1];
    const id = Number(url?.match(/\.(\d+)\/?$/)?.[1]);
    const at = new Date(item!.match(/<pubDate>([^<]+)<\/pubDate>/)?.[1] ?? "");
    if (title && url && Number.isSafeInteger(id) && id > 0) out.push({ id, title, url, ...(!Number.isNaN(at.getTime()) && { at }) });
  }
  return out;
}

const outsideLinks = (html: string) =>
  [
    ...new Set(
      [...html.matchAll(/<a[^>]+href="(https?:\/\/[^"]+)"/g)]
        .map((m) => m[1]!.replace(/&amp;/g, "&"))
        .filter((u) => !/^https?:\/\/([a-z0-9-]+\.)*odum(eros)?\.cl(\/|$)/i.test(u)),
    ),
  ].slice(0, 10);

/** Primer mensaje del tema, con el mismo formato que un mensaje de Telegram. `null` si la página no trae el mensaje. */
export function parseForumTopic(html: string, topic: ForumTopic): RawPost | null {
  const start = html.indexOf('<div class="bbWrapper">');
  if (start < 0) return null;
  const end = html.indexOf("js-selectToQuoteEnd", start);
  const body = html
    .slice(start, end < 0 ? start + 60_000 : html.lastIndexOf("<", end))
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<blockquote[\s\S]*?<\/blockquote>/gi, "")
    .replace(/<div class="odumCoupon"[^>]*data-code="([^"]+)"[\s\S]*?<\/div>/gi, "Cupón: $1<br />");
  const time = html.match(/<time[^>]+datetime="([^"]+)"[^>]*itemprop="datePublished"/)?.[1];
  const postedAt = time ? new Date(time) : new Date();
  const links = outsideLinks(body);
  // Solo fotos subidas al tema: las otras son adornos del foro ("cupones principales", emojis).
  const photo = body.match(/<img[^>]+src="(https:\/\/odum\.cl\/attachments\/[^"]+)"/)?.[1];
  // Etiqueta del título: a veces es la tienda ("MERCADO LIBRE").
  const label = htmlToText(html.match(/class="p-title-value"><span[^>]*>([^<]*)<\/span>/)?.[1] ?? "").replace(/[^\p{L}\p{N} ]/gu, "").trim();
  const store = label && !/^(ofertas?|cupon(es)?|descuentos?)$/i.test(label) ? `Tienda: ${label}` : "";
  // En el HTML del foro cada <br /> viene además con un salto de línea: solo cuenta el <br />.
  const text = htmlToText(body.replace(/\s*\n\s*/g, " "))
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/^ ?(pincha en mostrar más|ver cup[oó]n)\.? ?$/gim, "")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return {
    id: topic.id,
    postedAt: Number.isNaN(postedAt.getTime()) ? new Date() : postedAt,
    text: [topic.title, store, text].filter(Boolean).join("\n").slice(0, 4000),
    links,
    ...(photo && { photo }),
  };
}

// ─── Tema de los 6 primeros dígitos ─────────────────────────────────────────

export interface ForumReply {
  id: number;
  at: Date;
  text: string;
  /** Lo que citó al responder: suele ser la pregunta ("¿alguien tiene los de Cencosud Black?"). */
  quote: string;
  /** Links a tiendas (sin los del propio foro). */
  links: string[];
}

/** Respuestas de una página del tema, sin quién las escribió, y el número de página. */
export function parseForumReplies(html: string): { page: number; replies: ForumReply[] } {
  const page = Number(html.match(/<link rel="canonical" href="[^"]*\/page-(\d+)"/)?.[1] ?? 1);
  const replies: ForumReply[] = [];
  const parts = html.split(/data-content="post-(\d+)"/);
  for (let i = 1; i < parts.length; i += 2) {
    const chunk = parts[i + 1]!;
    const start = chunk.indexOf('<div class="bbWrapper">');
    const end = chunk.indexOf("js-selectToQuoteEnd", start);
    const at = new Date(chunk.match(/<time[^>]+datetime="([^"]+)"[^>]*itemprop="datePublished"/)?.[1] ?? "");
    if (start < 0 || end < 0 || Number.isNaN(at.getTime())) continue;
    const body = chunk.slice(start, chunk.lastIndexOf("<", end)).replace(/<script[\s\S]*?<\/script>/gi, "");
    const plain = (h: string) => htmlToText(h.replace(/\s*\n\s*/g, " ")).replace(/[\u200b\u200c\ufeff]/g, "").replace(/[ \t\u00a0]+/g, " ").replace(/ ?\n ?/g, "\n").trim();
    const quotes = [...body.matchAll(/<blockquote[\s\S]*?<\/blockquote>/gi)].map((m) =>
      plain(m[0].replace(/<div class="bbCodeBlock-title">[\s\S]*?<\/div>/gi, "").replace(/<div class="bbCodeBlock-expandLink[\s\S]*?<\/div>/gi, "")),
    );
    const own = body
      .replace(/<blockquote[\s\S]*?<\/blockquote>/gi, "\n")
      .replace(/<a[^>]+class="username"[^>]*>[\s\S]*?<\/a>/gi, "")
      .replace(/<div class="odumCoupon"[^>]*data-code="([^"]+)"[\s\S]*?<\/div>/gi, "Cupón: $1<br />");
    replies.push({ id: Number(parts[i]), at, text: plain(own), quote: quotes.join("\n"), links: outsideLinks(own) });
  }
  return { page, replies };
}

export interface ForumBin {
  bin: string;
  at: Date;
  bank?: string;
  type?: CardType;
  tier?: CardTier;
}

/**
 * Los 6 primeros dígitos de un trozo de texto. Todo grupo de números del trozo debe ser de 6 ("403351 412003"), o ser
 * uno solo escrito "4567 89" o con 8 dígitos (el formato nuevo). Cualquier otra cosa puede ser una tarjeta completa
 * o un precio, y se ignora entera.
 */
function digitsIn(part: string): string[] {
  if (/[$%]/.test(part)) return [];
  const groups = part.match(/\d+/g) ?? [];
  const shape = groups.map((g) => g.length).join(" ");
  const bins = groups.length && groups.every((g) => g.length === 6) ? groups : ["8", "4 4", "4 2"].includes(shape) ? [groups.join("").slice(0, 6)] : [];
  return bins.filter((b) => /^[2-6]/.test(b) && !/(000|900|990)$/.test(b));
}

const bankIn = (text: string) => {
  const b = detectBank(text);
  return b && !/^(Visa|Mastercard|American Express)$/.test(b) ? b : undefined;
};

/** Categoría que pide la pregunta, si nombra una sola ("Signature, Infinite y Singular" no dice cuál le dieron). */
function askedCategory(text: string) {
  const c = cardCategory(text);
  const f = foldText(text);
  if (Object.keys(CARD_TIERS).filter((t) => f.includes(t)).length > 1) delete c.tier;
  return c;
}

/** Números compartidos en las respuestas con id mayor que `after`. Banco y categoría: su línea, su mensaje, lo que cita o la pregunta anterior. */
export function forumBins(replies: ForumReply[], after = 0): ForumBin[] {
  const out = new Map<string, ForumBin>();
  for (const [i, r] of replies.entries()) {
    // "El 559391 no me sirvió": lo nombra, pero no lo está compartiendo.
    if (r.id <= after || binVerdict(r.text) === false || /no me (sirv|funcion|result)|no (sirve|funciona)/.test(foldText(r.text))) continue;
    const previous = replies.slice(Math.max(0, i - 3), i).reverse().map((p) => p.text).find((t) => /\?|algui?en|algun|busc|necesit/.test(foldText(t)) && !/\d{6}/.test(t));
    const lines = r.text.split("\n");
    // Una lista de varios bancos: lo que dice una línea no vale para las otras.
    const mixed = new Set(lines.map(bankIn).filter(Boolean)).size > 1;
    const whole = mixed ? "" : r.text;
    let section = "";
    for (const line of lines) {
      if (/^(tc|td|cr[eé]dito|d[eé]bito|prepago)s?:?$/i.test(line.trim())) section = line;
      let cursor = 0;
      for (const part of line.split(/[,;/]|\s(?:y|o)\s/)) {
        for (const bin of digitsIn(part)) {
          // Lo que está justo antes del número manda: "Gold - 496672 Platinum - 421401".
          const start = line.indexOf(bin.slice(0, 4), cursor);
          const before = line.slice(cursor, start);
          cursor = start + 4;
          const bank = bankIn(before) ?? (r.quote && !mixed ? bankIn(r.quote) : undefined) ?? bankIn(line) ?? bankIn(whole) ?? (mixed ? undefined : bankIn(previous ?? ""));
          const own = { ...cardCategory(section), ...cardCategory(whole), ...cardCategory(line), ...cardCategory(before) };
          // La pregunta completa lo que falta, salvo que pidiera la tarjeta de otro banco.
          const asked = r.quote || previous || "";
          const ask = mixed || (bankIn(asked) && bankIn(asked) !== bank) ? {} : askedCategory(asked);
          const type = own.type ?? ask.type;
          const tier = own.tier ?? ask.tier;
          // Si lo nombran de nuevo sin decir el tipo, se conserva el que ya se sabía.
          const known = out.get(bin);
          const keep = known && (!bank || !known.bank || known.bank === bank) ? known : undefined;
          out.set(bin, { ...keep, bin, at: r.at, ...(bank && { bank }), ...(type && { type }), ...(tier && { tier }) });
        }
      }
    }
  }
  return [...out.values()];
}

// ─── Temas largos: las ofertas están en las respuestas ──────────────────────

/** "CENCOMAY1426", "scotiasep26", "EATSBESTADO": códigos como los escriben en el foro, casi siempre sin decir "cupón". */
const isCode = (w: string) =>
  (/^[A-Za-z]{4,}\d{1,6}[A-Za-z]{0,4}$/.test(w) && w.length >= 8 && w.length <= 20) || (/^[A-Z]{8,20}$/.test(w) && !/^(CUPONES|DESCUENTOS?|RESTAURANTES?|SUPERMERCADOS?|PEDIDOSYA|ACTUALIZACION|SCOTIABANK|BANCOESTADO|SANTANDER|CENCOSUD|MERCADOPAGO|MASTERCARD)$/.test(w));
const BENEFIT = /\d\s?%|\$\s?\d|\b\d{1,3}(\.\d{3})+\b|\b\d+\s?(k|mil|lucas?|lukas?)\b|\bluca\b|gratis|2x1/i;
const OFFER_WORD = /cup[oó]n|descuento|dcto|dscto|ofert|cashback|devoluci[oó]n|promo|rebaja|c[oó]digo|gratis|env[ií]o gratis/i;
/** Preguntas, pedidos y reclamos: hablan de una oferta, pero no la entregan. */
const NOT_OFFER =
  /\?|\b(algui?en|alg[uú]n|alguna|busco|necesito)\b|\bno (me |nos )?(lo |la )?(deja|dej[oó]|pasa|pas[oó]|funciona|funcion[oó]|sirve|sirvi[oó])|agotad|intent[eé]|no me han|me cancel|se demora/i;

/** Junta cada código suelto con lo que da, que suele venir en la línea de al lado: "Cupón: SCOTIASEP26 30% tope 4 mil". */
function withCoupons(text: string): { text: string; count: number } {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const words = (l: string) => l.split(/[\s:,;()"“”.!]+/);
  let codes = lines.map((l) => (/https?:/.test(l) ? undefined : words(l).find(isCode)));
  // "superbestado", solo en su línea y en minúsculas: se acepta si no hay otro código y el mensaje dice qué da.
  if (!codes.some(Boolean) && BENEFIT.test(text)) codes = lines.map((l) => (/^[a-z]{8,20}$/.test(l) && !/mente$/.test(l) && !detectBank(l) && !STORE_WORD.test(l) ? l : undefined));
  if (!codes.some(Boolean)) return { text, count: 0 };
  const used = new Set<number>();
  const tidy = (s: string) => s.replace(/^[\s:,\-–•*]+|[\s:,\-–]+$/g, "").replace(/\s+/g, " ").trim();
  // "PedidosYa: … Rappi: …": cada código es de la app que encabeza su lista.
  const several = deliveryApps(text).length > 1;
  let section = "";
  const out = lines.map((l, i) => {
    const code = codes[i];
    if (!code) {
      if (l.length < 20 && deliveryApps(l).length === 1) section = deliveryApps(l)[0]!;
      return l;
    }
    const rest = tidy(l.replace(code, " "));
    const near = [i + 1, i - 1].find((j) => lines[j] && !codes[j] && !used.has(j) && BENEFIT.test(lines[j]!));
    if (near !== undefined && !BENEFIT.test(rest)) used.add(near);
    const benefit = BENEFIT.test(rest) || near === undefined ? rest : `${rest} ${tidy(lines[near]!)}`.trim();
    return `Cupón: ${code.toUpperCase()} ${several && section ? `${section}: ` : ""}${benefit}`.trim();
  });
  return { text: out.filter((_, i) => !used.has(i)).join("\n"), count: codes.filter(Boolean).length };
}
const FAILED = /intent[eé]|\bno (me |nos )?(lo |la )?(deja|dej[oó]|pasa|pas[oó]|funciona|funcion[oó]|sirve|sirvi[oó])/i;
/** Apps que nombra el mensaje ("BEPEYA0826" es de PedidosYa). */
function deliveryApps(text: string): string[] {
  return [/pedidos ?ya|peya/i.test(text) && "PedidosYa", /rappi(?! ?card)/i.test(text) && "Rappi", /\buber/i.test(text) && "Uber Eats"].filter(Boolean) as string[];
}
const STORE_WORD = /^(pedidosya|ubereats|restaurant\w*|supermercado)$/;

/** Respuestas de un tema largo que entregan una oferta o un cupón, con el mismo formato que un mensaje de Telegram. */
export function forumDeals(replies: ForumReply[], kind: "chat" | "delivery"): RawPost[] {
  const out: RawPost[] = [];
  for (const r of replies) {
    // "Respuestas: 48 Foro: OFERTAS": es la ficha de otro tema, que ya se lee por su cuenta.
    if (!r.text || r.text.length > 900 || /Respuestas: \d+ Foro:/.test(r.text)) continue;
    const coupons = kind === "delivery" ? withCoupons(r.text) : { text: r.text, count: extractCoupons(r.text).length };
    // Los links no cuentan como texto: "?ref=1" no es una pregunta ni "20%2F" un descuento.
    const plain = r.text.replace(/https?:\/\/\S+/g, " ");
    const offer = BENEFIT.test(plain) && (OFFER_WORD.test(plain) || r.links.length > 0);
    const talk = NOT_OFFER.test(plain);
    // Al contestarle a alguien rara vez se publica algo nuevo: ahí solo vale un código que diga qué da, o una lista de códigos.
    if (coupons.count === 0 ? !offer || talk || !!r.quote : coupons.count === 1 && (!BENEFIT.test(plain) || FAILED.test(plain))) continue;
    // La app va primero: "Unimarc en Rappi" y "Jumbo en Uber Eats" son cupones de la app, no del supermercado.
    const named = kind === "delivery" ? deliveryApps(r.text) : [];
    const app = (named.length || kind === "chat" ? named : deliveryApps(r.quote)).join(" y ");
    out.push({ id: r.id, postedAt: r.at, text: app ? `🎯 ${app}\n${coupons.text}` : coupons.text, links: r.links });
  }
  return out;
}
