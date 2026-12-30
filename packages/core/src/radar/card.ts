import { analyzeDealText } from "./index";

/*
 * "Ficha" corta de una oferta para el aviso: nombre del producto y precio (antes → ahora).
 * Sale del propio mensaje: título de la vista previa del link, la primera línea con sentido o el link de la tienda.
 * No se inventa nada: si no hay precio claro, no se muestra.
 */

export interface DealCard {
  title?: string;
  now?: number;
  before?: number;
  pct?: number;
  /** Historial de precios que trae el mensaje del bot ("Precio histórico 📉 26/11/2026 $15.195"), del más nuevo al más viejo. */
  history?: { date: string; price: number }[];
}

/**
 * Historial que publican los bots de ofertas debajo de "Precio histórico" o "Historial":
 * "26/11/2026 $15.195" o "$20.008 - 23/11/2026". Máx. 5 entradas; fecha como "26/11" (o "26/11/25" si es de otro año).
 */
export function priceHistory(text: string, now = new Date()): { date: string; price: number }[] {
  return datedHistory(text).map(({ at, price }) => {
    const dm = `${String(at.getDate()).padStart(2, "0")}/${String(at.getMonth() + 1).padStart(2, "0")}`;
    return { date: at.getFullYear() === now.getFullYear() ? dm : `${dm}/${String(at.getFullYear()).slice(2)}`, price };
  });
}

/** Lo mismo que priceHistory, con la fecha completa (para comparar el precio de hoy con el historial). */
export function datedHistory(text: string): { at: Date; price: number }[] {
  const start = historyStart(text);
  if (start < 0) return [];
  const out: { at: Date; price: number }[] = [];
  for (const line of text.slice(start).split("\n").slice(1)) {
    const date = line.match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
    const price = analyzeDealText(line).prices[0];
    if (!date || price == null) {
      if (out.length && line.trim()) break; // terminó el bloque del historial
      continue;
    }
    const year = date[3]!.length === 2 ? 2000 + Number(date[3]) : Number(date[3]);
    out.push({ at: new Date(year, Number(date[2]) - 1, Number(date[1])), price });
    if (out.length >= 5) break;
  }
  return out;
}

/** Dónde empieza el bloque "Precio histórico"/"Historial" que agregan los bots (-1 si no hay). */
export function historyStart(text: string): number {
  return text.search(/precio\s+hist[oó]rico|historial/i);
}

const URL_RE = /https?:\/\/\S+/gi;
/** Montos de un cupón, no del producto: "$2.500 OFF", "compras sobre $20.000", "pago mínimo $20.000", "tope $15.000". */
const COUPON_AMOUNT = /\$\s?\d[\d.]*\s*(?:off\b|de (?:descuento|dcto|dscto)\b)|\b(?:(?:compras?|pagos?|pedidos?)\s+(?:sobre|desde|m[ií]nim[oa]s?)|tope(?:\s+de)?)\s*:?\s*\$\s?\d[\d.]*/gi;
// Líneas que no son el nombre del producto (formato de los bots de ofertas).
const JUNK = /^(le[ií]do de la imagen|vendedor|producto|precio|historial|ver producto|vis[ií]tanos|oferta|link|comprar|cup[oó]n|c[oó]digo|env[ií]o|stock|disponible|aprovecha|corre|r[aá]pido)\b/i;

function cleanLine(line: string, store?: string): string {
  let s = line
    .replace(URL_RE, " ")
    .replace(/\b[A-DS]\s?Rank\b/gi, " ")
    .replace(/#[\wÁÉÍÓÚáéíóúñÑ]+/g, " ")
    .replace(/\b(dscto|dcto|desc|descuento)\.?\s*\d{1,2}(?:[.,]\d+)?\s?%/gi, " ")
    .replace(/\(?\d{1,2}(?:[.,]\d+)?\s?%\)?\s*(off|dcto|real)?/gi, " ")
    .replace(/\$\s?\d[\d.]*/g, " ")
    .replace(/(->|→|➡)/g, " ")
    .replace(/\p{Extended_Pictographic}|\p{Emoji_Modifier}|️|‍|⃣/gu, " ")
    .replace(/[|•·]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (store) {
    const re = new RegExp(`^${store.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b[\\s:-]*`, "i");
    s = s.replace(re, "");
  }
  return s.replace(/^[\s:,.\-–—]+|[\s:,.\-–—]+$/g, "").trim();
}

function isTitle(s: string): boolean {
  if (s.length < 8 || JUNK.test(s)) return false;
  return (s.match(/[A-Za-zÁÉÍÓÚáéíóúñÑ]{2,}/g) ?? []).length >= 2;
}

/** Nombre desde el link de la tienda: ".../product/123/Sony-Control-DualSense-White-PS5/456" → "Sony Control DualSense White PS5". */
export function titleFromUrl(url: string): string | undefined {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return undefined;
  }
  const best = path
    .split("/")
    .map((seg) => {
      try {
        return decodeURIComponent(seg);
      } catch {
        return seg;
      }
    })
    .map((seg) =>
      seg
        .replace(/\.(html?|aspx?|php)$/i, "")
        .replace(/^MLC-?\d+-?/i, "")
        .replace(/-_?JM$/i, "")
        .replace(/[-_+]+/g, " ")
        .replace(/[™®©]/g, "")
        .replace(/\s+\d{5,}$/, "")
        .trim(),
    )
    .filter((seg) => seg.split(" ").length >= 3 && /[a-z]{3,}/i.test(seg) && !/^\d+$/.test(seg))
    .sort((a, b) => b.length - a.length)[0];
  return best ? best.replace(/^./, (c) => c.toUpperCase()).slice(0, 120) : undefined;
}

export function dealCard(input: { text: string; previewTitle?: string | null; links?: string[]; store?: string }): DealCard {
  const card: DealCard = {};

  // Nombre: vista previa del link > primera línea con sentido > link de la tienda.
  const preview = input.previewTitle?.split(/\s[|–—]\s|\s-\s(?=[^-]*$)/)[0]?.trim();
  const fromText = input.text
    .split("\n")
    .map((l) => cleanLine(l, input.store))
    .find(isTitle);
  const fromUrl = (input.links ?? []).map(titleFromUrl).find(Boolean);
  const title = (preview && isTitle(preview) ? preview : undefined) ?? fromText ?? fromUrl;
  if (title) card.title = title.length > 110 ? `${title.slice(0, 107)}…` : title;

  const history = priceHistory(input.text);
  if (history.length) card.history = history;

  // Precio: "$16.490 -> $6.440" (antes → ahora); si no, un solo precio es el actual; dos, antes y ahora.
  // El bloque del historial no cuenta como precios del producto.
  const histStart = historyStart(input.text);
  const body = (histStart > 0 ? input.text.slice(0, histStart) : input.text).replace(COUPON_AMOUNT, " ");
  const lines = body.replace(URL_RE, " ").split("\n");
  const chain = lines.find((l) => /(->|→|➡)/.test(l) && analyzeDealText(l).prices.length >= 2);
  if (chain) {
    const ps = analyzeDealText(chain).prices;
    card.before = ps[0];
    card.now = ps[ps.length - 1];
  } else {
    const ps = analyzeDealText(body).prices;
    if (ps.length === 1) card.now = ps[0];
    else if (ps.length === 2) {
      card.before = Math.max(...ps);
      card.now = Math.min(...ps);
    }
  }
  if (card.before != null && card.now != null) {
    if (card.before > card.now) card.pct = Math.min(99, Math.round((1 - card.now / card.before) * 100));
    else delete card.before;
  }
  return card;
}
