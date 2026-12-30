import { datedHistory, dealCard } from "./card";
import { detectStore } from "./coupons";
import { productWords } from "./taste";

/*
 * Historial de precios propio, armado con lo que publican los canales. Cada producto se identifica por su link y,
 * aparte, por su nombre completo + tienda (el mismo producto en otro canal trae otro link).
 * Se guarda solo un número por producto y día: ni nombres ni links.
 */

/** Hash estable de 53 bits (cabe exacto en un number y en un bigint de Postgres). */
export function hash53(s: string): number {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

export interface PricePost {
  text: string;
  previewTitle?: string | null;
  links: string[];
  storeLinks: { url: string; storeName: string }[];
  postedAt: Date;
}

export interface PriceCard {
  store?: string;
  title?: string;
  now?: number;
  before?: number;
  /** Identidades del producto: primero la del link (si sirve) y al final la del nombre (si es bastante específico). */
  keys: number[];
}

/** Ficha de un producto en un link: no la portada, una categoría ni una búsqueda. */
function productUrl(u: string): string | undefined {
  if (!URL.canParse(u)) return undefined;
  const url = new URL(u);
  const path = url.pathname.replace(/\/+$/, "");
  if (!/\/(product|products|producto|productos|p|articulo|item)\/[^/]+|\/[^/]*\d{5,}[^/]*(\/p|\.html)?$|\/[^/]{12,}\/p$/i.test(path)) return undefined;
  return `${url.hostname.replace(/^www\./, "")}${path}`.toLowerCase();
}

/** Precio mínimo creíble: bajo esto suele ser una cuota, un cargo o un error de lectura. */
const MIN_PRICE = 500;

export function priceCard(p: PricePost): PriceCard {
  const store = p.storeLinks[0]?.storeName ?? detectStore(p.text, p.links);
  const card = dealCard({ text: p.text, previewTitle: p.previewTitle, links: [...p.storeLinks.map((l) => l.url), ...p.links], store });
  const keys: number[] = [];
  const url = [...p.storeLinks.map((l) => l.url), ...p.links].map(productUrl).find(Boolean);
  if (url) keys.push(hash53(`u:${url}`));
  // El nombre solo identifica si es largo: "Zapatilla Mujer" son mil productos distintos.
  const words = card.title ? [...productWords(card.title)] : [];
  if (store && words.length >= 4) keys.push(hash53(`t:${store.toLowerCase()}|${words.sort().join(" ")}`));
  return { store, title: card.title, // Bajo el mínimo solo si dice cuánto costaba ("$439.990 -> $1"). Al historial no entra: lo filtra pricePoints.
    now: card.now != null && (card.now >= MIN_PRICE || (card.before ?? 0) >= MIN_PRICE) ? card.now : undefined, before: card.before, keys };
}

/** Día de Chile, "2026-12-24". */
export const chileDay = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "America/Santiago" });
const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Lo que este mensaje aporta al historial: su precio de hoy y el "Precio histórico" que traiga escrito. */
export function pricePoints(p: PricePost, card = priceCard(p)): { key: number; day: string; price: number }[] {
  if (!card.keys.length) return [];
  const today = chileDay(p.postedAt);
  const days = new Map<string, number>();
  const add = (day: string, price: number) => {
    if (price >= MIN_PRICE && price < 50_000_000) days.set(day, Math.min(price, days.get(day) ?? Infinity));
  };
  if (card.now) add(today, card.now);
  for (const h of datedHistory(p.text)) {
    const day = localDay(h.at);
    // Fechas imposibles (futuras o de hace más de 2 años) son errores de lectura.
    if (day <= today && p.postedAt.getTime() - h.at.getTime() < 730 * 86_400_000) add(day, h.price);
  }
  return card.keys.flatMap((key) => [...days].map(([day, price]) => ({ key, day, price })));
}

/** Resumen del historial de un producto ANTES de esta oferta. */
export interface OwnHistory {
  min: number;
  minAt: Date;
  first: Date;
  firstPrice: number;
  /** En cuántos días distintos se vio. */
  days: number;
}

/** Junta los historiales por link y por nombre del mismo producto. */
export function mergeHistory(list: OwnHistory[]): OwnHistory | undefined {
  if (!list.length) return undefined;
  const cheapest = list.reduce((a, b) => (b.min < a.min ? b : a));
  const oldest = list.reduce((a, b) => (b.first < a.first ? b : a));
  return { min: cheapest.min, minAt: cheapest.minAt, first: oldest.first, firstPrice: oldest.firstPrice, days: Math.max(...list.map((h) => h.days)) };
}

/** Como precios con fecha, para compararlos igual que el "Precio histórico" del mensaje. */
export function historyEntries(h: OwnHistory | undefined): { at: Date; price: number }[] {
  if (!h) return [];
  const same = h.minAt.getTime() === h.first.getTime();
  return same ? [{ at: h.minAt, price: h.min }] : [{ at: h.minAt, price: h.min }, { at: h.first, price: h.firstPrice }];
}

const dm = (d: Date) => `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}`;

/** Frase para el aviso. Sin al menos 2 días vistos no se dice nada. */
export function ownHistoryLine(now: number | undefined, h: OwnHistory | undefined): string | undefined {
  if (!now || !h || h.days < 2) return undefined;
  const clp = `$${h.min.toLocaleString("es-CL")}`;
  if (now < h.min * 0.99) return `🏆 Más barato que nunca en tus canales (antes lo mejor fue ${clp} el ${dm(h.minAt)}, visto ${h.days} días)`;
  if (now <= h.min * 1.01) return `↔️ Igual a su mejor precio en tus canales (${dm(h.minAt)}, visto ${h.days} días)`;
  return `⚠️ En tus canales estuvo a ${clp} el ${dm(h.minAt)}`;
}
