import { looseBins, mergeHunt, mergePromos, type HuntItem } from "./coupon-hunt";
import { foldText } from "./search";

/* La respuesta corta del buscador de cupones: qué hay, qué no hay y dónde se buscó. */

const key = (s: string) => foldText(s).replace(/[^a-z0-9]/g, "");
const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** Nombre de la tienda para mostrar: como lo escribe una fuente, o con mayúscula inicial ("palumbo" → "Palumbo"). */
export function huntStoreName(store: string, items: HuntItem[]): string {
  const raw = store.trim();
  if (!raw || raw !== raw.toLowerCase()) return raw;
  const written = items.map((i) => i.store).find((s) => s && s !== s.toLowerCase() && key(s) === key(raw));
  return written ?? raw.replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase());
}

export interface HuntSummary {
  /** Hay algo que se puede usar hoy (o por confirmar). */
  tone: "found" | "maybe" | "none" | "searching";
  title: string;
  codes: string;
  cards: string;
  /** Números sueltos: nunca cuentan como descuento. */
  numbers: number;
}

export function huntSummary(items: HuntItem[], store: string, today: string, active = false): HuntSummary {
  const coupons = mergeHunt(items, today);
  const promos = mergePromos(items, today);
  const count = <T extends { status: string }>(list: T[], ...st: string[]) => list.filter((x) => st.includes(x.status)).length;
  const codes = { ok: count(coupons, "vigente"), maybe: count(coupons, "dudoso"), dead: count(coupons, "vencido") };
  const cards = { ok: count(promos, "vigente", "proxima"), maybe: count(promos, "dudosa"), dead: count(promos, "vencida") };
  const good = codes.ok + cards.ok;
  const maybe = codes.maybe + cards.maybe;
  const where = store ? `para ${store}` : "en las tiendas";
  const line = (c: typeof codes, none: string, dead: [string, string]) => {
    const live = [c.ok && n(c.ok, "vigente", "vigentes"), c.maybe && `${c.maybe} por confirmar`].filter(Boolean).join(" y ");
    const main = live || (active ? "Todavía ninguno" : none);
    return c.dead ? `${main} (${n(c.dead, ...dead)})` : main;
  };
  return {
    tone: good ? "found" : maybe ? "maybe" : active ? "searching" : "none",
    title: good
      ? `Encontramos ${n(good, "descuento", "descuentos")} ${where}`
      : maybe
        ? `Hay ${n(maybe, "descuento", "descuentos")} por confirmar ${where}`
        : active
          ? `Buscando descuentos ${where}…`
          : `No encontramos descuentos vigentes ${where}`,
    codes: line(codes, "Ninguno vigente", ["vencido", "vencidos"]),
    cards: line(cards, "Ninguno", ["vencido", "vencidos"]),
    numbers: looseBins(items).reduce((t, b) => t + b.bins.length, 0),
  };
}

const PLACES: Record<string, string> = {
  Radar: "Tus canales y grupos del Radar",
  "Telegram (cuenta dedicada)": "Otros chats y canales de Telegram",
  Telegram: "Otros chats y canales de Telegram",
  "Revisión de vigencia": "Comentarios sobre si los códigos aún funcionan",
};

/** Dónde se buscó y si se pudo revisar, sin nombres de herramientas. Manda el último intento de cada lugar. */
export function huntPlaces(log: { text: string }[]): { place: string; ok: boolean }[] {
  const out = new Map<string, boolean>();
  for (const { text } of log) {
    const at = text.indexOf(":");
    const label = at > 0 ? text.slice(0, at) : text;
    // "Internet: …" es el avance general; cada lugar de internet trae su propia línea.
    if (label === "Internet") continue;
    out.set(PLACES[label] ?? label, label !== "Telegram" && !/ninguna IA respondió/.test(text));
  }
  return [...out].map(([place, ok]) => ({ place, ok }));
}
