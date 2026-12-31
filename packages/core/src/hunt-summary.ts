import { looseBins, mergeHunt, mergePromos, type HuntCoupon, type HuntItem, type HuntPromo, appliesTo } from "./coupon-hunt";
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

const list = (parts: (string | 0 | false)[]) => {
  const p = parts.filter((x): x is string => !!x);
  return p.length > 1 ? `${p.slice(0, -1).join(", ")} y ${p.at(-1)}` : (p[0] ?? "");
};

/** Alguien dijo que le funcionó. */
export const isConfirmed = (c: HuntCoupon) => c.sources.some((s) => s.works === true);

/** Lo que da el código, si el texto de verdad lo dice (los mensajes dejan restos como ")", "💛" o ", te queda en:"). */
export function cleanBenefit(text?: string): string | undefined {
  const t = text?.replace(/^[^\p{L}\d$]+/u, "")
    // "(20% off pagando con CMR)": al quitar el primer paréntesis sobra el del final.
    .replace(/^([^()]*)\)/, "$1")
    .trim();
  // "o $53.363 llevando 2 con cupón OTRO10" habla de otro cupón.
  if (!t || /queda en|^o \$|con cup[oó]n/i.test(t) || !/\d\s?%|\$\s?\d|gratis|\d\s?x\s?\d|cuotas|descuento|dcto/i.test(t)) return undefined;
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** Los pocos que conviene probar primero (confirmados, repetidos, recientes y que dicen de cuánto son) y el resto. */
export function splitCoupons(coupons: HuntCoupon[], max = 5): { best: HuntCoupon[]; rest: HuntCoupon[] } {
  const value = (c: HuntCoupon) => (isConfirmed(c) ? 100 : 0) + c.score + (cleanBenefit(c.benefit) ? 5 : 0);
  const usable = coupons.filter((c) => c.status === "vigente").sort((a, b) => value(b) - value(a) || (b.lastSeen ?? "").localeCompare(a.lastSeen ?? ""));
  const doubtful = coupons.filter((c) => c.status === "dudoso");
  return { best: usable.slice(0, max), rest: [...usable.slice(max), ...doubtful] };
}

/** Quien busca un producto no puede usar los descuentos que son solo para servicios: van aparte. */
export function splitServices(promos: HuntPromo[], product: string): { usable: HuntPromo[]; services: HuntPromo[] } {
  const apart = !!product.trim() && !/servicio/i.test(product) && !appliesTo(`en ${product}`)?.servicesOnly;
  return { usable: promos.filter((p) => !apart || !p.servicesOnly), services: promos.filter((p) => apart && p.servicesOnly) };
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

export function huntSummary(items: HuntItem[], store: string, today: string, active = false, product = ""): HuntSummary {
  const coupons = mergeHunt(items, today);
  const promos = splitServices(mergePromos(items, today), product).usable;
  const count = <T extends { status: string }>(list: T[], ...st: string[]) => list.filter((x) => st.includes(x.status)).length;
  const codes = { sure: coupons.filter((c) => c.status === "vigente" && isConfirmed(c)).length, ok: count(coupons, "vigente"), maybe: count(coupons, "dudoso"), dead: count(coupons, "vencido") };
  const cards = { sure: 0, ok: count(promos, "vigente", "proxima"), maybe: count(promos, "dudosa"), dead: count(promos, "vencida") };
  const good = codes.ok + cards.ok;
  const maybe = codes.maybe + cards.maybe;
  const where = store ? `para ${store}` : "en las tiendas";
  const line = (c: typeof codes, none: string, dead: [string, string]) => {
    const live = list([c.sure && n(c.sure, "confirmado", "confirmados"), c.ok - c.sure && n(c.ok - c.sure, "probable", "probables"), c.maybe && n(c.maybe, "dudoso", "dudosos")]);
    const main = live || (active ? "Todavía ninguno" : none);
    return c.dead ? `${main} (${n(c.dead, ...dead)})` : main;
  };
  return {
    tone: good ? "found" : maybe ? "maybe" : active ? "searching" : "none",
    title: good
      ? `Encontramos ${n(good, "posible descuento", "posibles descuentos")} ${where}`
      : maybe
        ? `Encontramos solo ${n(maybe, "descuento dudoso", "descuentos dudosos")} ${where}`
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
    out.set(PLACES[label] ?? label, label !== "Telegram" && !/ninguna IA respondió|no se pudo leer/.test(text));
  }
  return [...out].map(([place, ok]) => ({ place, ok }));
}
