import { foldText } from "../search";
import { chileDate } from "../pharmacy-benefits";
import { detectBank } from "./bins";
import { dealCategories, type DealCategory } from "./categories";
import { detectStore, extractCoupons } from "./coupons";

/*
 * Descuentos de tiendas por día, según lo que publican los canales y grupos ("Nike: 30% con Banco de Chile los lunes").
 * Por patrones, sin IA. Solo cuentan los que dicen cuándo valen y de qué tienda son; uno publicado varias semanas el
 * mismo día ("Hoy martes 20%...") se muestra como algo que se repite.
 */

export interface StoreDay {
  store: string;
  percent: number;
  upTo?: boolean;
  /** Con qué se obtiene: "Banco de Chile", "clientes Entel". */
  who?: string;
  /** A qué aplica ("Mascotas"). Sin esto: el mensaje no nombra una categoría. */
  on?: string;
  code?: string;
  /** 0 = domingo … 6 = sábado. Vacío: todos los días hasta `until`. */
  days: number[];
  /** Último día, aaaa-mm-dd. */
  until?: string;
  /** Cuántas semanas distintas se publicó, si nadie dijo que fuera semanal. */
  weeks?: number;
  /** Último mensaje que lo nombra. */
  seen: string;
  url?: string;
  /** Anotado desde la página del banco o la tienda (`store-benefits.ts`), no desde Telegram: `seen` es la fecha de revisión. */
  official?: boolean;
  /** No se pudo comprobar en la página oficial. */
  unconfirmed?: boolean;
  where?: "online" | "local" | "ambos";
  /** Condiciones: tope, compra mínima, exclusiones. */
  detail?: string;
  /** La página oficial dice que en la web se activa poniendo como cupón los 6 primeros dígitos de la tarjeta. */
  sixDigits?: boolean;
  /** La tienda vende solo lo que dice `on`: en sus propios productos vale siempre, aunque el título no nombre la categoría. */
  wholeStore?: boolean;
  /** Expresión regular, sin tildes ni mayúsculas, que debe calzar con lo buscado o el producto. Manda sobre la categoría de `on`. */
  match?: string;
}

const DAY = ["domingo", "lunes", "martes", "miercoles", "jueves", "viernes", "sabado"];
const MONTH = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const DAY_NAME = `(${DAY.join("|")})`;

const TOPICS: { label: string; re: RegExp; cats: DealCategory[] }[] = [
  { label: "Mascotas", re: /\bmascotas?\b/, cats: ["mascotas"] },
  { label: "Pañales", re: /\bpanales\b/, cats: ["bebe"] },
  { label: "Suplementos", re: /\b(?:suplementos?|creatina|whey|proteinas?)\b/, cats: ["salud"] },
  { label: "Supermercado", re: /\bsupermercados?\b/, cats: ["supermercado"] },
  { label: "Belleza", re: /\b(?:belleza|perfumes?|maquillaje)\b/, cats: ["belleza", "perfumes"] },
  { label: "Moda", re: /\b(?:moda|vestuario|ropa)\b/, cats: ["ropa", "calzado", "accesorios", "ropa_interior"] },
  { label: "Calzado", re: /\b(?:calzado|zapatillas)\b/, cats: ["calzado"] },
  { label: "Tecnología", re: /\btecnologia\b/, cats: ["tecnologia"] },
  { label: "Electrohogar", re: /\belectrohogar\b/, cats: ["electrohogar"] },
  { label: "Juguetes", re: /\bjuguetes?\b/, cats: ["juguetes"] },
];

/**
 * Campañas que se publican sin nombrar la tienda. Comprobadas el 25/12/2026: los temas del foro que las publica son de
 * Mercado Libre, y el cupón de suplementos (SUPLEMENTOS20) aparece en ofertas de Falabella con CMR.
 */
const CAMPAIGNS: [RegExp, string][] = [
  [/copec ?pay|\bmeli[a-z]*\d/, "Mercado Libre"],
  [/categoria mascotas|seccion mascotas?|scotia.{0,40}mascotas/, "Mercado Libre"],
  [/suplementos.{0,20}cupon 20/, "Falabella"],
];

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const noon = (date: string) => Date.parse(`${date}T12:00:00Z`);
const weekday = (date: string) => new Date(noon(date)).getUTCDay();
const addDays = (date: string, n: number) => iso(noon(date) + n * 86_400_000);
/** El próximo día `d` de la semana, contando desde `date` (puede ser el mismo). */
const nextWeekday = (date: string, d: number) => addDays(date, (d - weekday(date) + 7) % 7);

/** "23 de diciembre" → la fecha más cercana a la del mensaje. */
function dateOf(day: number, month: number, posted: string): string | undefined {
  const year = Number(posted.slice(0, 4));
  const near = [year - 1, year, year + 1]
    .map((y) => Date.UTC(y, month, day, 12))
    .filter((ms) => new Date(ms).getUTCDate() === day)
    .sort((a, b) => Math.abs(a - noon(posted)) - Math.abs(b - noon(posted)))[0];
  return near === undefined ? undefined : iso(near);
}

interface When {
  days: number[];
  until?: string;
  /** Vale solo esa fecha. */
  once?: boolean;
}

function whenOf(t: string, posted: string): When | undefined {
  // "Miércoles 23 de Diciembre": solo ese día.
  const dated = t.match(new RegExp(`\\b${DAY_NAME},? (\\d{1,2}) de ${`(${MONTH.join("|")})`}`));
  if (dated) {
    const until = dateOf(Number(dated[2]), MONTH.indexOf(dated[3]!), posted);
    return until ? { days: [weekday(until)], until, once: true } : undefined;
  }
  const today = t.match(new RegExp(`\\bhoy,? (?:es )?${DAY_NAME}`));
  if (today) return DAY.indexOf(today[1]!) === weekday(posted) ? { days: [weekday(posted)], until: posted, once: true } : undefined;

  // Hasta cuándo: "hasta el 23", "hasta el domingo", "de diciembre".
  const month = t.match(new RegExp(`\\b(${MONTH.join("|")})\\b`))?.[1];
  const last = t.match(/\bhasta el (?:\w+ )?(\d{1,2})\b(?! ?%)/)?.[1];
  const lastDay = t.match(new RegExp(`\\bhasta (?:el |este )?${DAY_NAME}`))?.[1];
  const inMonth = month ? MONTH.indexOf(month) : Number(posted.slice(5, 7)) - 1;
  let until = last ? dateOf(Number(last), inMonth, posted) : undefined;
  if (last && until && until < posted && !month) until = dateOf(Number(last), (inMonth + 1) % 12, posted);
  if (!until && lastDay) until = nextWeekday(posted, DAY.indexOf(lastDay));
  if (!until && month) until = iso(Date.UTC(Number((dateOf(15, inMonth, posted) ?? posted).slice(0, 4)), inMonth + 1, 0, 12));

  const rest = lastDay ? t.replace(new RegExp(`\\bhasta (?:el |este )?${lastDay}`), " ") : t;
  const range = rest.match(new RegExp(`\\b${DAY_NAME} (?:a|al|hasta el) ${DAY_NAME}`));
  if (range) {
    const [from, to] = [DAY.indexOf(range[1]!), DAY.indexOf(range[2]!)];
    const days = Array.from({ length: ((to - from + 7) % 7) + 1 }, (_, i) => (from + i) % 7);
    // Sin "todos los" ni fecha, es la semana en que se publicó.
    return { days, until: until ?? (/\btod[oa]s\b|cada semana/.test(rest) ? undefined : nextWeekday(posted, to)) };
  }
  const days = [...new Set([...rest.matchAll(new RegExp(`\\b${DAY_NAME}s?\\b`, "g"))].map((m) => DAY.indexOf(m[1]!)))];
  if (!days.length) return until ? { days: [], until } : undefined;
  // "Todos los jueves", "los lunes y miércoles", "martes de pañales": cada semana. Un día suelto no dice si se repite.
  const weekly = new RegExp(`\\b(?:tod[oa]s los|cada|los) ${DAY_NAME}|\\b${DAY_NAME} de [a-z]`).test(rest);
  if (weekly || until) return { days, ...(until && { until }) };
  return days.length === 1 ? { days, until: nextWeekday(posted, days[0]!), once: true } : undefined;
}

type Found = StoreDay & { once?: boolean };

/** Descuento de una tienda con sus días, o `undefined` si el mensaje no es eso (o no se sabe la tienda). */
export function parseStoreDay(text: string, links: string[], postedAt: Date): Found | undefined {
  const raw = text.replace(/https?:\/\/\S+/g, " ").replace(/[*_~`]/g, "").replace(/\s+/g, " ").trim();
  const t = foldText(raw);
  // Preguntas, listas de cupones y precios de un producto no son descuentos de la tienda.
  if (raw.length > 420 || /\?|->|→|precio historico|\bvendedor\b|b?rank\b|leido de la imagen/.test(t) || /\bcupones (?:para |de )?(?:hoy|disponibles)|nuevos cupones|\$ ?\d[\d.]* con\b/.test(t)) return undefined;
  const pct = t.match(/(hasta (?:un )?)?\b(\d{1,2}) ?%/);
  const percent = Number(pct?.[2]);
  if (!pct || percent < 5 || percent > 80) return undefined;

  const campaign = CAMPAIGNS.find(([re]) => re.test(t))?.[1];
  const named = raw.match(/^[^\p{L}\d]*([\p{L}][\p{L}'’.& ]{2,24}):\s/u)?.[1]?.trim();
  const known = detectStore(raw, links);
  // "CMR" y "Entel" dicen con qué se paga, no la tienda; un dominio suelto suele ser el del foro o de un acortador.
  const sure = known && !/[./]/.test(known) && known !== "Entel" && !(known === "Falabella" && !t.includes("falabella")) ? known : undefined;
  const label = named && !/^(?:ofertas?|link|tipo|autor|cupon(?:es)?|codigo|nuevo|ojo|dato|info|descuento)\b/.test(foldText(named)) ? named : undefined;
  const store = campaign ?? sure ?? label;
  if (!store) return undefined;

  const posted = chileDate(postedAt);
  const when = whenOf(t, posted);
  if (!when) return undefined;
  const bank = detectBank(raw);
  const who = bank ?? (/\bentel\b/.test(t) ? "clientes Entel" : undefined);
  const on = TOPICS.find((x) => x.re.test(t))?.label;
  const code = extractCoupons(raw)[0]?.code ?? raw.match(/\bcon ([A-Z][A-Z0-9]{6,20})\b/)?.[1];
  const useCode = code && !(who && foldText(who).includes(foldText(code))) ? code : undefined;
  return { store, percent, ...(pct[1] && { upTo: true }), ...(who && { who }), ...(on && { on }), ...(useCode && { code: useCode }), ...when, seen: postedAt.toISOString() };
}

const SEMANAL_DIAS = 14;

/** Junta los mensajes del mismo descuento y deja los que valen hoy o en los próximos 7 días, primero los de hoy. */
export function storeDays(posts: { text: string; links: string[]; postedAt: Date; url?: string }[], today = chileDate()): StoreDay[] {
  const groups = new Map<string, Found[]>();
  for (const p of posts) {
    const d = parseStoreDay(p.text, p.links, p.postedAt);
    if (!d) continue;
    const key = [d.store, d.on ?? d.who ?? d.code ?? d.percent, d.days.join()].join("|");
    groups.set(key, [...(groups.get(key) ?? []), { ...d, ...(p.url && { url: p.url }) }]);
  }
  const out = [...groups.values()].flatMap((all): StoreDay[] => {
    all.sort((a, b) => b.seen.localeCompare(a.seen));
    const { once, ...last } = all[0]!;
    const weekly = all.some((d) => !d.once && !d.until);
    const dates = new Set(all.filter((d) => d.once).map((d) => d.until!)).size;
    const who = last.who ?? all.find((d) => d.who)?.who;
    const deal: StoreDay = { ...last, ...(who && { who }) };
    if (weekly || dates >= 2) {
      delete deal.until;
      if (!weekly) deal.weeks = dates;
      // Los códigos y fechas cambian cada semana; si dejaron de publicarlo, no se promete.
      if (once || !weekly) delete deal.code;
      if (addDays(chileDate(new Date(last.seen)), SEMANAL_DIAS) < today) return [];
    }
    return nextValid(deal, today) ? [deal] : [];
  });
  return out.sort(byNextDay(today));
}

/** Primero los que valen antes; entre esos, el mayor. */
export const byNextDay = (today: string) => (a: StoreDay, b: StoreDay) =>
  (nextValid(a, today) ?? "9").localeCompare(nextValid(b, today) ?? "9") || b.percent - a.percent;

/** Próxima fecha en que vale (hoy inclusive), dentro de una semana. */
export function nextValid(d: Pick<StoreDay, "days" | "until">, today = chileDate()): string | undefined {
  for (let i = 0; i < 7; i++) {
    const date = addDays(today, i);
    if (d.until && date > d.until) return undefined;
    if (!d.days.length || d.days.includes(weekday(date))) return date;
  }
  return undefined;
}

/** ¿Podría servir para lo buscado? Los que nombran una categoría, solo si lo buscado es de esa categoría. */
export function dayFits(d: Pick<StoreDay, "on" | "match">, query: string, titles: string[] = []): boolean {
  if (d.match) {
    const re = new RegExp(d.match);
    return [query, ...titles.slice(0, 5)].some((x) => re.test(foldText(x)));
  }
  const topic = TOPICS.find((x) => x.label === d.on);
  if (!topic) return true;
  if (topic.re.test(foldText(query))) return true;
  const own = dealCategories(query);
  const cats = own.length ? own : titles.slice(0, 5).flatMap((x) => dealCategories(x));
  return topic.cats.some((c) => cats.includes(c));
}

const PRETTY = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const shortDate = (d: string) => `${Number(d.slice(8))}/${Number(d.slice(5, 7))}`;

/** "Todos los martes", "De miércoles a viernes", "Lunes, miércoles y viernes, hasta el 23/12","Todos los días hasta el 27/12". */
export function dayText(d: Pick<StoreDay, "days" | "until">): string {
  // "Todos los sábados": en plural solo cambian sábado y domingo.
  const names = d.days.map((x) => PRETTY[x]! + (!d.until && (x === 0 || x === 6) ? "s" : ""));
  const list = names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} y ${names.at(-1)}`;
  // Tres o más seguidos: "De miércoles a viernes".
  const run = d.days.length > 2 && d.days.every((x, i) => i === 0 || x === (d.days[i - 1]! + 1) % 7);
  const text = !names.length ? "todos los días" : run ? `de ${PRETTY[d.days[0]!]} a ${PRETTY[d.days.at(-1)!]}` : d.until ? list : `todos los ${list}`;
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}${d.until ? `${names.length ? "," : ""} hasta el ${shortDate(d.until)}` : ""}`;
}

const storeKey = (s: string) => foldText(s).replace(/\.(cl|com)$/, "").replace(/[^a-z0-9]/g, "");
export const sameStore = (a: string, b: string) => storeKey(a) === storeKey(b);

/** ¿Lo buscado nombra la tienda o marca? "polera under armour" → Under Armour. */
export function namesStore(query: string, store: string): boolean {
  const words = foldText(query).split(/[^a-z0-9]+/).filter(Boolean);
  return words.some((_, i) => [1, 2, 3].some((n) => words.slice(i, i + n).join("") === storeKey(store)));
}

/** Los que se pueden usar en esta búsqueda: de una tienda donde apareció el producto (o que la búsqueda nombra) y que sirvan para él. */
export function daysForSearch(days: StoreDay[], query: string, titles: string[], stores: string[]): StoreDay[] {
  return days.filter((d) => (stores.some((s) => sameStore(s, d.store)) || namesStore(query, d.store)) && (d.wholeStore || dayFits(d, query, titles)));
}

/** El mejor para un producto: el mayor de los que valen hoy; si hoy no hay, el mayor de la semana. */
export function bestDay(days: StoreDay[], today = chileDate()): StoreDay | undefined {
  const top = (list: StoreDay[]) => [...list].sort((a, b) => b.percent - a.percent)[0];
  return top(days.filter((d) => nextValid(d, today) === today)) ?? top(days);
}
