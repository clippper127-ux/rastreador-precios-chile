import { foldText } from "../search";
import { binVerdict, CARD_TIERS, cardCategory, detectBank, type CardTier, type CardType } from "./bins";
import { htmlToText, type RawPost } from "./index";

/*
 * Odum (odum.cl): foro chileno de ofertas. Publica un canal RSS por sección, solo con título y link; el cupón, la
 * tienda y el precio están en el primer mensaje del tema, que se lee sin cuenta. Aquí solo se interpreta el HTML.
 * No se guarda quién publicó ni las respuestas.
 */

export const ODUM = {
  id: "f:odum",
  handle: "odum.cl",
  title: "Odum",
  feeds: [
    "https://odum.cl/comunidad/ofertas-bolsas-de-compras.243/index.rss",
    "https://odum.cl/comunidad/cupones-y-descuentosboletos-de-entrada.376/index.rss",
  ],
  /** Tema donde la comunidad junta los 6 primeros dígitos de cada banco. */
  binsTopic: 40599,
} as const;

/** ¿Escribió "odum", "odum.cl" o un link del foro? */
export const isOdum = (input: string) => /^(?:(?:https?:\/\/)?(?:www\.)?odum\.cl(?:\/.*)?|odum)$/i.test(input.trim());

/** Link al mensaje original de un canal público de Telegram o de un tema de Odum. */
export function postUrl(handle: string, externalId: number): string {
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
  const links = [...body.matchAll(/<a[^>]+href="(https?:\/\/[^"]+)"/g)]
    .map((m) => m[1]!.replace(/&amp;/g, "&"))
    .filter((u) => !/^https?:\/\/([a-z0-9-]+\.)*odum(eros)?\.cl(\/|$)/i.test(u));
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
    links: [...new Set(links)].slice(0, 10),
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
    const plain = (h: string) => htmlToText(h.replace(/\s*\n\s*/g, " ")).replace(/[ \t\u00a0]+/g, " ").trim();
    const quotes = [...body.matchAll(/<blockquote[\s\S]*?<\/blockquote>/gi)].map((m) =>
      plain(m[0].replace(/<div class="bbCodeBlock-title">[\s\S]*?<\/div>/gi, "").replace(/<div class="bbCodeBlock-expandLink[\s\S]*?<\/div>/gi, "")),
    );
    replies.push({ id: Number(parts[i]), at, text: plain(body.replace(/<blockquote[\s\S]*?<\/blockquote>/gi, "\n")), quote: quotes.join("\n") });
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
