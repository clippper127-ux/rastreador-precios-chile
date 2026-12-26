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
}

/** Temas del canal RSS. Los números crecen: un tema antiguo que alguien respondió conserva el suyo. */
export function parseForumFeed(xml: string): ForumTopic[] {
  const out: ForumTopic[] = [];
  for (const [, item] of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const title = htmlToText(item!.match(/<title>([\s\S]*?)<\/title>/)?.[1]?.replace(/^<!\[CDATA\[|\]\]>$/g, "") ?? "");
    const url = item!.match(/<link>\s*(https:\/\/odum\.cl\/tema\/[^<\s]+?)\s*<\/link>/)?.[1];
    const id = Number(url?.match(/\.(\d+)\/?$/)?.[1]);
    if (title && url && Number.isSafeInteger(id) && id > 0) out.push({ id, title, url });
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
