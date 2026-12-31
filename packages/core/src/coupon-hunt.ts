import { foldText } from "./search";

/*
 * Buscador profundo de cupones: lógica pura (sin red ni base de datos).
 * - Qué buscar en cada "frente" (sitio oficial, redes, foros, bancos, sitios de cupones, Telegram).
 * - Validar lo que responde la IA: solo códigos que aparecen textuales en una cita (la IA no puede inventarlos).
 * - Juntar el mismo código visto en varias fuentes y calcular qué tan probable es que funcione HOY.
 *
 * Nadie puede asegurar que un cupón funciona sin probarlo en la caja de la tienda (y eso no se automatiza:
 * sería hacer compras de prueba). La confianza sale de: fecha, fuente, cuántos lo repiten y si la gente
 * dice que le funcionó o que ya no.
 */

export type HuntSourceKind = "oficial" | "redes" | "foro" | "banco" | "sitio-cupones" | "telegram" | "web";

export const HUNT_KIND_LABEL: Record<HuntSourceKind, string> = {
  oficial: "Sitio oficial",
  redes: "Redes sociales",
  foro: "Foros y comentarios",
  banco: "Bancos y medios de pago",
  "sitio-cupones": "Sitio de cupones",
  telegram: "Telegram",
  web: "Web",
};

export interface HuntSource {
  kind: HuntSourceKind;
  /** Nombre del sitio, canal o grupo. */
  title: string;
  url?: string;
  /** Fecha de la publicación (AAAA-MM-DD), si se sabe. */
  date?: string;
  /** Texto donde aparece el código. */
  quote?: string;
  /** La fuente dice que funcionó (true), que ya no (false) o no dice (null). */
  works: boolean | null;
}

export interface HuntCandidate {
  code: string;
  store?: string;
  benefit?: string;
  conditions?: string;
  minPurchase?: number;
  /** Vence (AAAA-MM-DD), si la fuente lo dice. */
  validUntil?: string;
  source: HuntSource;
}

export type HuntStatus = "vigente" | "dudoso" | "vencido";
export type HuntConfidence = "alta" | "media" | "baja";

export interface HuntCoupon {
  code: string;
  store?: string;
  benefit?: string;
  conditions?: string;
  minPurchase?: number;
  validUntil?: string;
  sources: HuntSource[];
  /** Fecha más reciente en que alguien lo publicó o confirmó. */
  lastSeen?: string;
  status: HuntStatus;
  confidence: HuntConfidence;
  score: number;
  /** Por qué tiene esa confianza (para mostrar). */
  reasons: string[];
}

export interface HuntAngle {
  id: string;
  kind: HuntSourceKind;
  label: string;
  /** Qué y dónde buscar (va dentro del prompt). */
  where: (target: string) => string;
  /** También pide campañas con tarjetas y bancos (descuentos sin código). */
  promos?: boolean;
}

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

/**
 * Búsquedas en un buscador (Tavily) para cada frente: 2 por frente. `store` vacío = todas las tiendas.
 * Se busca con el mes y el año para traer lo reciente.
 */
export function huntQueries(angleId: string, store: string, extra: string | undefined, today: string): string[] {
  const s = store.trim() || "tiendas Chile";
  const x = extra?.trim() ? ` ${extra.trim()}` : "";
  const month = `${MONTHS[Number(today.slice(5, 7)) - 1]} ${today.slice(0, 4)}`;
  const q: Record<string, string[]> = {
    oficial: [`${s}${x} cupón código de descuento ${month}`, `${s} bases legales promoción código descuento ${today.slice(0, 4)}`],
    redes: [`${s}${x} código descuento instagram tiktok ${month}`, `${s} cupón telegram ofertas chile`],
    foros: [`${s}${x} cupón funciona reddit chile`, `cupones ${s} chile verificados ${month}`],
    // Con tienda, sin el producto: el descuento del banco es para toda la tienda ("palumbo cera" no encontraba el 40% de Palumbo).
    bancos: [`${s}${store.trim() ? "" : x} descuento pagando con tarjeta banco ${month}`, `${s} cuotas sin interés tarjeta ${month}`],
    beneficios: [`beneficios ${s} descuento Santander Banco de Chile BCI Scotiabank ${month}`, `${s} descuento Mach Tenpo Mercado Pago BancoEstado ${month}`],
  };
  return q[angleId] ?? [`${s}${x} cupón descuento ${month}`];
}

/**
 * Prompt para EXTRAER (sin buscar) códigos y campañas de páginas ya leídas por el buscador.
 * La IA solo puede usar el texto entregado: así los códigos siempre se pueden comprobar contra la página.
 */
export function extractPrompt(angle: HuntAngle, target: string, today: string): string {
  return [
    `Hoy es ${today} (Chile). Te paso páginas que encontró un buscador al buscar cupones de descuento para ${target}.`,
    angle.promos
      ? "Extrae (a) códigos de descuento y (b) campañas con tarjetas, bancos o medios de pago (descuento al pagar con cierta tarjeta, días con descuento, cuotas sin interés, cashback)."
      : "Extrae los códigos de descuento.",
    "Reglas:",
    "- Usa SOLO el texto de las páginas de abajo. NUNCA inventes ni completes códigos, porcentajes ni fechas.",
    '- "cita" debe ser una frase copiada textual de la página, que contenga el código (o el banco y el beneficio).',
    '- "url" debe ser la URL de la página de donde sacaste el dato; "publicado", la fecha de esa página si aparece.',
    "- Descarta lo vencido y lo que no sea para Chile. Solo códigos para escribir al pagar (no referidos de personas).",
    "- Si no hay nada útil, responde listas vacías.",
    `Responde SOLO con JSON: ${angle.promos ? `${JSON_SHAPE.slice(0, -1)},${PROMO_SHAPE}}` : JSON_SHAPE}`,
  ].join("\n");
}

/** Páginas → texto para la IA (cada una con su URL, título y fecha). */
export function pagesText(pages: { url: string; title?: string; content?: string; published?: string }[], max = 24_000): string {
  let out = "";
  for (const [i, p] of pages.entries()) {
    const block = `\n### Página ${i + 1}\nURL: ${p.url}\nTítulo: ${p.title ?? ""}\nFecha: ${p.published ?? "desconocida"}\n${p.content ?? ""}\n`;
    if (out.length + block.length > max) break;
    out += block;
  }
  return out;
}

/** Frentes de búsqueda: cada uno es una consulta con búsqueda en internet. */
export const HUNT_ANGLES: HuntAngle[] = [
  {
    id: "oficial",
    kind: "oficial",
    promos: true,
    label: "Sitio oficial y app",
    where: (t) =>
      `el sitio web oficial de ${t} en Chile: banners, página de promociones o "cupones", bases legales y términos y condiciones de promociones (ahí aparecen los códigos con su vigencia), correos de newsletter publicados y la app.`,
  },
  {
    id: "redes",
    kind: "redes",
    label: "Redes sociales y Telegram",
    where: (t) =>
      `publicaciones recientes en Instagram, TikTok, Facebook, X (Twitter) y YouTube (también descripciones de videos) de ${t} o de influencers y creadores chilenos con códigos para ${t}; y canales públicos de Telegram (páginas t.me/s/...) y de WhatsApp de ofertas de Chile.`,
  },
  {
    id: "foros",
    kind: "foro",
    label: "Foros, comentarios y sitios de cupones",
    where: (t) =>
      `foros y comentarios: Reddit (r/chile, r/RepublicaDeChile y otros de Chile), blogs y sitios de ofertas chilenos, hilos de "códigos que funcionan" y respuestas donde la gente dice si un código de ${t} le funcionó o no; y sitios de cupones con fecha de verificación (muchos publican códigos viejos o falsos: anota la fecha).`,
  },
  {
    id: "bancos",
    kind: "banco",
    promos: true,
    label: "Bancos, billeteras y apps",
    where: (t) =>
      `códigos de descuento para ${t} entregados por bancos, tarjetas, billeteras y medios de pago de Chile (Mach, Tenpo, Mercado Pago, BancoEstado, Santander, Banco de Chile, CMR, Ripley, Lider BCI, Copec Pay, etc.), programas de beneficios (Club La Tercera, Clan El Mercurio, cajas de compensación) y apps de delivery.`,
  },
  {
    id: "beneficios",
    kind: "banco",
    label: "Campañas de bancos y tarjetas",
    promos: true,
    where: (t) =>
      `las páginas de beneficios y descuentos de los bancos y tarjetas de Chile (Santander, Banco de Chile, BancoEstado, BCI, Scotiabank, Itaú, Security, Falabella/CMR, Ripley, Lider BCI, Cencosud Scotiabank, Tenpo, Mach, Mercado Pago, Copec Pay) con campañas vigentes en ${t}: porcentaje de descuento, días de la semana, cuotas sin interés, tope de descuento y vigencia.`,
  },
];

/** Fecha de hoy en Chile (AAAA-MM-DD). */
export function chileToday(now = new Date()): string {
  return now.toLocaleDateString("en-CA", { timeZone: "America/Santiago" });
}

const DAY = 86_400_000;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

/** Texto de la tienda para el prompt ("" = todas). */
export function huntTarget(store: string, extra?: string): string {
  const s = store.trim();
  const base = s ? `la tienda "${s}"` : "tiendas chilenas (retail, supermercados, tecnología, moda, farmacias y delivery)";
  return extra?.trim() ? `${base} (en especial para: ${extra.trim()})` : base;
}

const JSON_SHAPE = `{"cupones":[{"codigo":"TEXTO EXACTO A ESCRIBIR EN LA CAJA","tienda":"","beneficio":"ej: 15% de descuento / $10.000 off","condiciones":"categorías, medio de pago, primera compra, tope...","compra_minima":número o null,"vence":"AAAA-MM-DD" o null,"publicado":"AAAA-MM-DD" o null,"fuente":"nombre del sitio, cuenta o foro","url":"link de la publicación","cita":"frase textual de la fuente donde aparece el código","funciona":true si alguien confirma que funcionó, false si dicen que ya no, null si no se sabe}]}`;

const PROMO_SHAPE = `"campanas":[{"banco":"banco, tarjeta o medio de pago","tarjeta":"ej: Visa Signature, crédito, débito, o null","tienda":"","beneficio":"ej: 20% de descuento / 6 cuotas sin interés / $15.000 de descuento","condiciones":"días, tope de descuento, compra mínima, categorías, online o tienda física","desde":"AAAA-MM-DD" o null,"vence":"AAAA-MM-DD" o null,"publicado":"AAAA-MM-DD" o null,"fuente":"nombre del sitio","url":"link","cita":"frase textual de la fuente que nombra el banco o tarjeta y el beneficio"}]`;

/** Prompt de un frente de búsqueda. */
export function huntPrompt(angle: HuntAngle, target: string, today: string): string {
  if (angle.promos) {
    return [
      `Hoy es ${today} (Chile). Eres un buscador de cupones y de campañas de descuento con tarjetas y bancos para compras en Chile.`,
      `Busca en internet, a fondo y con varias búsquedas distintas, para ${target}: (a) códigos de descuento y (b) campañas con tarjetas, bancos o medios de pago (descuentos por pagar con cierta tarjeta, días con descuento, cuotas sin interés, cashback).`,
      `Dónde buscar: ${angle.where(target)}`,
      "Reglas:",
      "- Solo lo que leíste en una fuente. NUNCA inventes códigos, porcentajes ni fechas. Si no encuentras nada, responde listas vacías.",
      "- Campañas: solo las vigentes hoy o que empiezan en los próximos 14 días. Indica la vigencia exacta si la fuente la dice.",
      '- "cita" debe contener el código (cupones) o el nombre del banco/tarjeta y el beneficio (campañas), tal como aparece en la fuente.',
      "- Hasta 15 cupones y 15 campañas, los más recientes primero.",
      `Responde SOLO con JSON (sin texto antes ni después), con esta forma: ${JSON_SHAPE.slice(0, -1)},${PROMO_SHAPE}}`,
    ].join("\n");
  }
  return [
    `Hoy es ${today} (Chile). Eres un buscador de cupones de descuento para compras en Chile.`,
    `Busca en internet, a fondo y con varias búsquedas distintas (en español, con palabras como "cupón", "código de descuento", "código promocional", "descuento", el mes y el año), cupones o códigos de descuento para ${target}.`,
    `Dónde buscar: ${angle.where(target)}`,
    "Reglas:",
    "- Solo códigos que leíste textualmente en una fuente. NUNCA inventes ni completes un código. Si no encuentras ninguno, responde la lista vacía.",
    "- Solo códigos para escribir al pagar (no descuentos automáticos sin código, no códigos de referido de personas particulares).",
    "- Prioriza lo publicado en los últimos 30 días. Descarta lo vencido o publicado hace más de 90 días, salvo que diga claramente que sigue vigente.",
    '- "cita" debe contener el código tal cual aparece en la fuente.',
    "- Si alguien comenta que un código no funcionó o expiró, inclúyelo con funciona=false.",
    "- Hasta 15 cupones, los más recientes primero.",
    `Responde SOLO con JSON (sin texto antes ni después), con esta forma: ${JSON_SHAPE}`,
  ].join("\n");
}

/** Prompt para revisar códigos ya encontrados: ¿siguen funcionando hoy? */
export function verifyPrompt(items: { code: string; store?: string }[], today: string): string {
  const list = items.map((c) => `- ${c.code}${c.store ? ` (${c.store})` : ""}`).join("\n");
  return [
    `Hoy es ${today} (Chile). Revisa en internet, uno por uno, si estos códigos de descuento siguen vigentes HOY en Chile.`,
    "Busca el código exacto entre comillas, junto a la tienda: bases legales, publicaciones y sobre todo comentarios recientes de personas que lo usaron.",
    list,
    "Responde SOLO con JSON, con un elemento por código que encuentres mencionado (omite los que no aparezcan en ninguna parte):",
    JSON_SHAPE,
    'Usa "funciona": true solo si alguien confirma que le funcionó recientemente; false si dicen que expiró, se agotó o no funciona; null si solo aparece publicado.',
  ].join("\n");
}

/** Palabras que la IA a veces devuelve como "código" y no lo son. */
const NOT_CODES = new Set(
  "CUPON CUPONES CODIGO CODIGOS CODE DESCUENTO DESCUENTOS PROMO PROMOCION OFERTA OFERTAS NINGUNO NULL NONE NA N/A SIN CODIGO TEXTO EXACTO EJEMPLO XXXX XXXXX XXXXXX ABC123 BLACKFRIDAY CYBERDAY GRATIS ENVIO HOY"
    .split(" "),
);

/** Código normalizado (mayúsculas, sin espacios ni comillas), o undefined si no parece un código. */
export function normalizeCode(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const c = raw
    .trim()
    .replace(/^["'“”`*]+|["'“”`*]+$/g, "")
    .toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9_-]{2,29}$/.test(c)) return undefined;
  if (NOT_CODES.has(c) || !/[A-Z]/.test(c) || /^X+$/.test(c)) return undefined;
  return c;
}

const str = (x: unknown, max: number) => (typeof x === "string" && x.trim() ? x.replace(/\s+/g, " ").trim().slice(0, max) : undefined);
const isoDate = (x: unknown) => (typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x.trim()) && !Number.isNaN(Date.parse(x)) ? x.trim() : undefined);
const httpUrl = (x: unknown) => {
  if (typeof x !== "string") return undefined;
  try {
    const u = new URL(x.trim());
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString().slice(0, 500) : undefined;
  } catch {
    return undefined;
  }
};

/** Contiene el código como palabra (no dentro de otra). */
export function quoteHasCode(text: string, code: string): boolean {
  const esc = code.replace(/[-]/g, "\\-");
  return new RegExp(`(^|[^A-Z0-9])${esc}([^A-Z0-9]|$)`).test(foldText(text).toUpperCase());
}

/**
 * Respuesta de la IA → candidatos válidos. Un código entra solo si aparece en su cita o en el texto de una
 * página que la IA abrió (así no puede inventarlo). Fechas futuras de publicación se descartan.
 */
export function parseHuntAnswer(
  json: unknown,
  kind: HuntSourceKind,
  today: string,
  opts: { pages?: { url: string; content?: string }[]; defaultStore?: string; requirePage?: boolean } = {},
): HuntCandidate[] {
  const list = (json as { cupones?: unknown })?.cupones;
  if (!Array.isArray(list)) return [];
  const out: HuntCandidate[] = [];
  for (const item of list.slice(0, 30)) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const code = normalizeCode(r.codigo);
    if (!code) continue;
    const quote = str(r.cita, 300);
    const inPage = (opts.pages ?? []).some((p) => p.content && quoteHasCode(p.content, code));
    if (opts.requirePage ? !inPage : !(quote && quoteHasCode(quote, code)) && !inPage) continue;
    const published = isoDate(r.publicado);
    const min = typeof r.compra_minima === "number" && r.compra_minima > 0 && r.compra_minima < 100_000_000 ? Math.round(r.compra_minima) : undefined;
    const url = httpUrl(r.url);
    const store = str(r.tienda, 40) ?? opts.defaultStore;
    const own = store && hostOf(url)?.replace(/[.-]/g, "").includes(foldText(store).replace(/[^a-z0-9]/g, ""));
    out.push({
      code,
      store: str(r.tienda, 40) ?? (opts.defaultStore || undefined),
      benefit: str(r.beneficio, 140),
      conditions: str(r.condiciones, 240),
      minPurchase: min,
      validUntil: isoDate(r.vence),
      source: {
        // El dominio de la tienda (paris.cl) es fuente oficial aunque lo haya traído la búsqueda en foros.
        kind: own ? "oficial" : kindFromUrl(url, kind),
        title: str(r.fuente, 60) ?? hostOf(url) ?? HUNT_KIND_LABEL[kind],
        url,
        date: published && published <= today ? published : undefined,
        quote,
        works: r.funciona === true ? true : r.funciona === false ? false : null,
      },
    });
  }
  return out;
}

/** Tipo de fuente según el link (una búsqueda "oficial" puede devolver un hilo de Reddit, por ejemplo). */
export function kindFromUrl(url: string | undefined, fallback: HuntSourceKind): HuntSourceKind {
  const host = hostOf(url);
  if (!host) return fallback;
  if (/(^|\.)(reddit\.com|foro|forum)/.test(host)) return "foro";
  if (/(^|\.)(instagram|tiktok|facebook|fb|x|twitter|youtube|youtu|threads)\.(com|be|net)$/.test(host)) return "redes";
  if (/(^|\.)(t\.me|telegram\.me|whatsapp\.com)$/.test(host)) return "telegram";
  if (/cupon|coupon|promocode|descuento|voucher/.test(host)) return "sitio-cupones";
  return fallback;
}

function hostOf(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return undefined;
  }
}

/** Sitios donde cada cuenta, canal o hilo es una fuente distinta (no el sitio entero). */
const PER_ACCOUNT = /(^|\.)(t\.me|reddit\.com|instagram\.com|tiktok\.com|facebook\.com|x\.com|twitter\.com|youtube\.com|threads\.net)$/;

/** Clave de una fuente para no contarla dos veces: mismo sitio (o misma cuenta en redes), aunque venga de otro frente. */
function sourceKey(s: HuntSource): string {
  if (!s.url) return `${s.kind}:${s.title.toLowerCase()}`;
  try {
    const u = new URL(s.url);
    const host = u.hostname.replace(/^www\./, "").toLowerCase();
    if (!PER_ACCOUNT.test(host)) return host;
    return `${host}/${u.pathname.split("/").filter(Boolean).slice(0, host === "reddit.com" ? 4 : host === "t.me" && u.pathname.startsWith("/s/") ? 2 : 1).join("/").toLowerCase()}`;
  } catch {
    return s.title.toLowerCase();
  }
}

const KIND_TRUST: HuntSourceKind[] = ["oficial", "banco", "telegram", "foro", "redes", "web", "sitio-cupones"];

/** Mismo código: de la misma tienda o sin tienda conocida. */
const storeKey = (s?: string) => (s ? foldText(s).replace(/[^a-z0-9]/g, "") : "");

/**
 * Junta los candidatos por código (y tienda) y calcula estado y confianza al día de `today`.
 * Orden: vigentes primero, después por puntaje.
 */
export function mergeHunt(items: HuntItem[], today: string): HuntCoupon[] {
  const groups = new Map<string, HuntCandidate[]>();
  for (const c of items.filter((x): x is HuntCandidate => !isPromo(x))) {
    // Si el mismo código ya está con una tienda, el que viene sin tienda se suma a ese grupo.
    const withStore = [...groups.keys()].find((k) => k.startsWith(`${c.code}|`) && (!storeKey(c.store) || k === `${c.code}|${storeKey(c.store)}`));
    const key = withStore ?? `${c.code}|${storeKey(c.store)}`;
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  // Un grupo "sin tienda" se une al único grupo con tienda del mismo código.
  for (const [k, list] of groups) {
    if (!k.endsWith("|")) continue;
    const others = [...groups.keys()].filter((o) => o !== k && o.startsWith(k));
    if (others.length === 1) {
      groups.set(others[0]!, [...groups.get(others[0]!)!, ...list]);
      groups.delete(k);
    }
  }
  return [...groups.values()].map((list) => scoreGroup(list, today)).sort((a, b) => rank(a) - rank(b) || b.score - a.score);
}

const rank = (c: HuntCoupon) => (c.status === "vigente" ? 0 : c.status === "dudoso" ? 1 : 2);
const pick = <T>(list: HuntCandidate[], f: (c: HuntCandidate) => T | undefined) => list.map(f).find((x) => x !== undefined && x !== "");

/** Días que un código sigue siendo creíble si nadie dice hasta cuándo vale. En Chile suelen durar un par de días. */
export const COUPON_FRESH_DAYS = 7;

/** Sin vigencia escrita y sin nadie que lo haya visto esta semana (o sin fecha): lo más probable es que ya no sirva. */
export function isStaleCoupon(c: Pick<HuntCoupon, "validUntil" | "lastSeen">, today: string): boolean {
  if (c.validUntil) return c.validUntil < today;
  return !c.lastSeen || daysBetween(c.lastSeen, today) > COUPON_FRESH_DAYS;
}

function scoreGroup(list: HuntCandidate[], today: string): HuntCoupon {
  // Fuentes únicas (la más reciente de cada sitio).
  const byKey = new Map<string, HuntSource>();
  for (const c of list) {
    const k = sourceKey(c.source);
    const prev = byKey.get(k);
    if (!prev) {
      byKey.set(k, c.source);
      continue;
    }
    // Misma fuente vista desde dos frentes: se queda la fecha más nueva, el reporte (funciona/no) y el tipo más confiable.
    byKey.set(k, {
      ...((c.source.date ?? "") > (prev.date ?? "") ? c.source : prev),
      kind: KIND_TRUST.indexOf(c.source.kind) < KIND_TRUST.indexOf(prev.kind) ? c.source.kind : prev.kind,
      works: prev.works ?? c.source.works,
      quote: prev.quote ?? c.source.quote,
    });
  }
  const sources = [...byKey.values()].sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
  const reasons: string[] = [];
  let score = 0;

  const kinds = new Set(sources.map((s) => s.kind));
  const independent = sources.length;
  score += Math.min(independent, 4) * 2;
  if (independent > 1) reasons.push(`aparece en ${independent} fuentes`);
  if (kinds.has("oficial")) {
    score += 3;
    reasons.push("lo publica la tienda");
  }
  if (kinds.has("banco")) score += 2;
  if (kinds.has("telegram")) score += 1;
  if (kinds.size === 1 && kinds.has("sitio-cupones")) {
    score -= 2;
    reasons.push("solo en sitios de cupones (suelen tener códigos viejos)");
  }

  const lastSeen = sources.map((s) => s.date).find(Boolean);
  if (lastSeen) {
    const age = daysBetween(lastSeen, today);
    if (age <= 3) score += 4;
    else if (age <= 10) score += 2;
    else if (age <= 30) score += 1;
    else if (age > 60) score -= 3;
    reasons.push(age <= 0 ? "visto hoy" : age === 1 ? "visto ayer" : `visto hace ${age} días`);
  } else {
    score -= 1;
    reasons.push("sin fecha de publicación");
  }

  const yes = sources.filter((s) => s.works === true);
  const no = sources.filter((s) => s.works === false);
  score += Math.min(yes.length, 3) * 3 - no.length * 4;
  if (yes.length) reasons.push(yes.length === 1 ? "alguien confirmó que funcionó" : `${yes.length} confirman que funcionó`);
  if (no.length) reasons.push(no.length === 1 ? "alguien dijo que ya no funciona" : `${no.length} dicen que ya no funciona`);

  const validUntil = list
    .map((c) => c.validUntil)
    .filter((d): d is string => !!d)
    .sort()
    .at(-1);
  // El último reporte (por fecha) dice que no funciona, y es más nuevo que cualquier confirmación.
  const newestReport = sources.find((s) => s.works !== null);
  let status: HuntStatus;
  if (validUntil && validUntil < today) {
    status = "vencido";
    reasons.unshift(`venció el ${validUntil}`);
  } else if (newestReport?.works === false && no.length >= yes.length) {
    status = "vencido";
  } else {
    if (validUntil) {
      score += 2;
      reasons.push(`vigente hasta el ${validUntil}`);
    }
    status = score >= 4 && !isStaleCoupon({ validUntil, lastSeen }, today) ? "vigente" : "dudoso";
  }
  const confidence: HuntConfidence = status === "vencido" || isStaleCoupon({ validUntil, lastSeen }, today) ? "baja" : score >= 9 ? "alta" : score >= 4 ? "media" : "baja";
  const best = list.find((c) => c.source.kind === "oficial") ?? list[0]!;
  return {
    code: best.code,
    store: pick(list, (c) => c.store),
    benefit: best.benefit ?? pick(list, (c) => c.benefit),
    conditions: best.conditions ?? pick(list, (c) => c.conditions),
    minPurchase: best.minPurchase ?? pick(list, (c) => c.minPurchase),
    validUntil,
    sources: sources.slice(0, 8),
    lastSeen,
    status,
    confidence,
    score,
    reasons,
  };
}


// ─── Campañas con tarjetas y bancos (descuentos sin código) ──────────────────

export interface HuntPromoCandidate {
  type: "campana";
  bank: string;
  /** BIN (6 primeros dígitos) de las tarjetas que aplican, si alguien los publicó. */
  bins?: string[];
  card?: string;
  store?: string;
  benefit: string;
  conditions?: string;
  /** Lo que dice la ficha del banco sobre en qué aplica. */
  detail?: string;
  validFrom?: string;
  validUntil?: string;
  source: HuntSource;
  /** Solo los dígitos de una tarjeta que alguien compartió: nadie dijo que den descuento en la tienda buscada. */
  loose?: boolean;
  /** Tienda para la que los compartieron, cuando es otra. */
  sharedFor?: string;
}

/** Lo que se guarda de una búsqueda: códigos y campañas. */
export type HuntItem = HuntCandidate | HuntPromoCandidate;

export const isPromo = (x: HuntItem): x is HuntPromoCandidate => (x as HuntPromoCandidate).type === "campana";

/** Dígitos sueltos, no una campaña. Un beneficio sin %, monto ni cuotas ("¿alguien comparte sus 6 números?") tampoco lo es. */
export const isLooseBin = (p: HuntPromoCandidate) => !!p.loose || (!!p.bins?.length && !/\d\s?%|\$\s?\d|\d+\s?cuotas|sin inter/i.test(p.benefit));

export interface LooseBin {
  bin: string;
  date?: string;
  url?: string;
  sharedFor?: string;
}

/** Números de tarjeta sueltos, por banco (los bancos con más primero, los sin banco al final). */
export function looseBins(items: HuntItem[]): { bank?: string; bins: LooseBin[] }[] {
  const all = items.filter(isPromo);
  const seen = new Set(all.filter((p) => !isLooseBin(p)).flatMap((p) => p.bins ?? []));
  const byBank = new Map<string, LooseBin[]>();
  for (const p of all.filter(isLooseBin))
    for (const bin of p.bins ?? []) {
      if (seen.has(bin)) continue;
      seen.add(bin);
      const bank = p.bank === NO_BANK ? "" : p.bank;
      byBank.set(bank, [...(byBank.get(bank) ?? []), { bin, date: p.source.date, url: p.source.url, sharedFor: p.sharedFor }]);
    }
  return [...byBank].sort(([a, x], [b, y]) => Number(!a) - Number(!b) || y.length - x.length || a.localeCompare(b)).map(([bank, bins]) => ({ ...(bank && { bank }), bins }));
}
/** "Banco" de los BIN publicados sin decir de cuál son. */
export const NO_BANK = "Tarjetas por BIN";

export type PromoStatus = "vigente" | "proxima" | "vencida" | "dudosa";

export interface HuntPromo {
  bank: string;
  bins: string[];
  card?: string;
  store?: string;
  benefit: string;
  conditions?: string;
  detail?: string;
  /** En qué aplica ("Solo servicios"). Sin valor: ninguna fuente lo dice. */
  applies?: string;
  /** No sirve para comprar un producto. */
  servicesOnly: boolean;
  validFrom?: string;
  validUntil?: string;
  sources: HuntSource[];
  lastSeen?: string;
  status: PromoStatus;
  confidence: HuntConfidence;
  score: number;
  reasons: string[];
}

/** Bancos, tarjetas y medios de pago de Chile (nombre visible → variantes sin tildes). */
const BANKS: [string, RegExp][] = [
  ["Santander", /santander/],
  ["Banco de Chile", /banco de chile|bancochile|\bbco\.? (de )?chile|banco edwards|\bedwards\b/],
  ["BancoEstado", /banco ?estado|cuenta rut/],
  // Antes que BCI y Scotiabank: "Lider BCI" y "Cencosud Scotiabank" son tarjetas de la tienda.
  ["Lider BCI", /lider bci|tarjeta lider|lider (mastercard|visa)/],
  ["Cencosud", /cencosud/],
  ["BCI", /\bbci\b/],
  ["Scotiabank", /scotia/],
  ["Itaú", /\bitau\b/],
  ["Security", /banco security|\bsecurity\b/],
  ["Banco Falabella / CMR", /\bcmr\b|banco falabella/],
  ["Banco Ripley", /banco ripley|tarjeta ripley|ripley mastercard/],
  ["Tenpo", /tenpo/],
  ["Mach", /\bmach\b/],
  ["Mercado Pago", /mercado ?pago/],
  ["Copec Pay", /copec pay/],
  ["BICE", /\bbice\b/],
  ["Banco Consorcio", /consorcio/],
  ["Coopeuch", /coopeuch/],
  ["Prex", /\bprex\b/],
  ["Rappi Card", /rappi ?card/],
  ["Tarjeta ABC", /tarjeta abc|abc ?visa/],
  ["Tricard", /tricard/],
  ["Chek", /\bchek\b/],
  ["Tapp", /\btapp\b/],
  ["Los Héroes", /(tarjeta|prepago|caja) (de )?los heroes/],
  ["Visa", /\bvisa\b/],
  ["Mastercard", /mastercard/],
  ["American Express", /american express|\bamex\b/],
];

/** Bancos y tarjetas para elegir (sin las redes: Visa y Mastercard las dice el primer dígito). */
export const BANK_NAMES: string[] = BANKS.map(([n]) => n).filter((n) => !["Visa", "Mastercard", "American Express"].includes(n));

/** Nombre normalizado del banco o tarjeta (o el texto tal cual si no se conoce). */
export function bankName(raw: string): string {
  const f = foldText(raw);
  return BANKS.find(([, re]) => re.test(f))?.[0] ?? raw.trim();
}

/** Respuesta de la IA → campañas válidas (la cita debe nombrar el banco y traer un beneficio con número). */
export function parsePromoAnswer(json: unknown, kind: HuntSourceKind, today: string, opts: { defaultStore?: string } = {}): HuntPromoCandidate[] {
  const list = (json as { campanas?: unknown })?.campanas;
  if (!Array.isArray(list)) return [];
  const out: HuntPromoCandidate[] = [];
  for (const item of list.slice(0, 30)) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const bankRaw = str(r.banco, 50);
    const benefit = str(r.beneficio, 140);
    const quote = str(r.cita, 300);
    if (!bankRaw || !benefit || !quote) continue;
    const bank = bankName(bankRaw);
    const fq = foldText(quote);
    // La cita debe nombrar el banco/tarjeta (cualquiera de sus variantes) y traer un número (%, $, cuotas).
    const known = BANKS.find(([n]) => n === bank)?.[1];
    if (!(known ? known.test(fq) : fq.includes(foldText(bankRaw)))) continue;
    if (!/\d/.test(quote)) continue;
    const url = httpUrl(r.url);
    const store = str(r.tienda, 40) ?? opts.defaultStore;
    const published = isoDate(r.publicado);
    out.push({
      type: "campana",
      bank,
      card: str(r.tarjeta, 50),
      store: store || undefined,
      benefit,
      conditions: str(r.condiciones, 240),
      validFrom: isoDate(r.desde),
      validUntil: isoDate(r.vence),
      source: {
        kind: kindFromUrl(url, kind),
        title: str(r.fuente, 60) ?? hostOf(url) ?? HUNT_KIND_LABEL[kind],
        url,
        date: published && published <= today ? published : undefined,
        quote,
        works: null,
      },
    });
  }
  return out;
}

/** "$64.990 -> $26.990": la rebaja de un producto, no un descuento del banco. */
const isProductDeal = (t: string) => /\$\s?[\d.]+\s*(->|→|➡)/.test(t);

/** Campañas en un mensaje de ofertas (sin IA): líneas que nombran un banco/tarjeta y un beneficio. */
export function extractBankPromos(text: string): { bank: string; benefit: string }[] {
  const out = new Map<string, { bank: string; benefit: string }>();
  for (const line of text.replace(/https?:\/\/\S+/g, " ").split(/\n+/)) {
    const f = foldText(line);
    if (!/\d{1,2}\s?%|cuotas? sin inter|\$\s?\d/.test(f) || isProductDeal(line)) continue;
    if (!/(tarjeta|banco|pagando|paga con|con tu|cuotas|dcto|descuento|cashback)/.test(f) && !/\b(cmr|mach|tenpo)\b/.test(f)) continue;
    const hit = BANKS.find(([, re]) => re.test(f));
    if (!hit) continue;
    const benefit = line.replace(/[*_~`]/g, "").replace(/\s+/g, " ").trim().slice(0, 140);
    if (!out.has(hit[0])) out.set(hit[0], { bank: hit[0], benefit });
  }
  return [...out.values()];
}

/** Números del beneficio ("20%", "6 cuotas") para saber si dos campañas son la misma. */
const benefitKey = (b: string) =>
  (foldText(b).match(/\d+(?:[.,]\d+)?\s?(?:%|cuotas?)/g) ?? [])
    .map((x) => x.replace(/\s/g, ""))
    .sort()
    .join("+");

const SERVICE = /\b(servicios? de (?!entrega|despacho|enfermeria)|(en|para) servicios\b|corte de pelo|en cortes?\b|brushing|coloracion|alisado|manicure|pedicure|depilacion|masajes?|limpieza facial)/;
const PRODUCT = /\b(en|sobre|de) (todos los |todas las |los )?(productos|marcas)\b|productos seleccionados/;

/** En qué aplica un descuento, según el texto de su ficha. Si no lo dice, undefined: no se adivina. */
export function appliesTo(text?: string): { label: string; servicesOnly: boolean } | undefined {
  const t = foldText(text ?? "").replace(/\s+/g, " ");
  const is = (label: string, servicesOnly = false) => ({ label, servicesOnly });
  const product = PRODUCT.test(t);
  if (SERVICE.test(t)) return product ? is("Servicios y productos") : is("Solo servicios", true);
  if (/\bmedicamentos genericos\b/.test(t)) return is("Solo medicamentos genéricos");
  if (/\bmedicamentos y vitaminas\b/.test(t)) return is(/\bproductos seleccionados\b/.test(t) ? "Medicamentos, vitaminas y algunos productos" : "Medicamentos y vitaminas");
  if (/\bmedicamentos y (articulos|productos) de cuidado personal\b/.test(t)) return is("Medicamentos y cuidado personal");
  if (/^en cuidado de la piel\b/.test(t)) return is("Cuidado de la piel");
  if (/\b(en|sobre) (los |todos los )?medicamentos\b/.test(t)) return is("Medicamentos");
  if (/\b(productos|categorias|marcas) seleccionad[ao]s\b/.test(t)) return is("Productos seleccionados");
  if (/\b(toda la tienda|todos los productos|todas? (tu|tus|la|las) compras?|en (tu|tus) compras?|(total|monto) de (la|tu|su) (compra|boleta))\b/.test(t)) return is("En toda la compra");
  return undefined;
}

/** Junta campañas repetidas (mismo banco, tienda y números del beneficio) y calcula su estado al día. */
export function mergePromos(items: HuntItem[], today: string): HuntPromo[] {
  const groups = new Map<string, HuntPromoCandidate[]>();
  // La ficha ya leída manda: lo que otra parte resumió de la web de ese banco ("20% de descuento", sin decir en qué) la repite peor.
  const siteOf = (u?: string) => u?.match(/^https:\/\/[^/]+/)?.[0];
  const read = new Set(items.filter(isPromo).filter((x) => x.detail && x.source.kind === "banco").map((x) => siteOf(x.source.url)));
  for (const p of items.filter(isPromo).filter((x) => !isLooseBin(x) && !isProductDeal(x.benefit) && (x.detail || !x.source.url || !read.has(siteOf(x.source.url))))) {
    const key = `${foldText(p.bank)}|${storeKey(p.store)}|${benefitKey(p.benefit) || foldText(p.benefit).slice(0, 30)}`;
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  const rankP = (p: HuntPromo) => ({ vigente: 0, proxima: 1, dudosa: 2, vencida: 3 })[p.status];
  return [...groups.values()].map((g) => scorePromo(g, today)).sort((a, b) => rankP(a) - rankP(b) || b.score - a.score);
}

function scorePromo(list: HuntPromoCandidate[], today: string): HuntPromo {
  const byKey = new Map<string, HuntSource>();
  for (const p of list) {
    const k = sourceKey(p.source);
    const prev = byKey.get(k);
    if (!prev || (p.source.date ?? "") > (prev.date ?? "")) byKey.set(k, p.source);
  }
  const sources = [...byKey.values()].sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
  const reasons: string[] = [];
  let score = Math.min(sources.length, 4) * 2;
  if (sources.length > 1) reasons.push(`aparece en ${sources.length} fuentes`);
  if (sources.some((s) => s.kind === "oficial" || s.kind === "banco")) {
    score += 3;
    reasons.push("lo publica la tienda o el banco");
  }
  const lastSeen = sources.map((s) => s.date).find(Boolean);
  if (lastSeen) {
    const age = daysBetween(lastSeen, today);
    score += age <= 7 ? 3 : age <= 30 ? 1 : age > 60 ? -3 : 0;
    reasons.push(age <= 0 ? "visto hoy" : age === 1 ? "visto ayer" : `visto hace ${age} días`);
  }
  const validFrom = list.map((p) => p.validFrom).filter((d): d is string => !!d).sort()[0];
  const validUntil = list
    .map((p) => p.validUntil)
    .filter((d): d is string => !!d)
    .sort()
    .at(-1);
  let status: PromoStatus;
  if (validUntil && validUntil < today) status = "vencida";
  else if (validFrom && validFrom > today) status = "proxima";
  else {
    if (validUntil) score += 3;
    status = score >= 5 ? "vigente" : "dudosa";
  }
  const best = list.find((p) => p.source.kind === "oficial" || p.source.kind === "banco") ?? list[0]!;
  const detail = best.detail ?? list.map((p) => p.detail).find(Boolean);
  const applies = appliesTo(detail) ?? list.map((p) => appliesTo([p.benefit, p.conditions].filter(Boolean).join(". "))).find(Boolean);
  return {
    detail,
    applies: applies?.label,
    servicesOnly: !!applies?.servicesOnly,
    bank: best.bank,
    bins: [...new Set(list.flatMap((p) => p.bins ?? []).filter((b) => /^\d{6}$/.test(b)))].sort().slice(0, 30),
    card: best.card ?? list.map((p) => p.card).find(Boolean),
    store: best.store ?? list.map((p) => p.store).find(Boolean),
    benefit: best.benefit,
    conditions: best.conditions ?? list.map((p) => p.conditions).find(Boolean),
    validFrom,
    validUntil,
    sources: sources.slice(0, 6),
    lastSeen,
    status,
    confidence: status === "vencida" ? "baja" : score >= 9 ? "alta" : score >= 5 ? "media" : "baja",
    score,
    reasons,
  };
}
