import { foldText } from "../search";
import { datedHistory, dealCard, historyStart } from "./card";
import { dealCategories, type DealCategory } from "./categories";

/** Minúsculas, sin tildes, solo letras y números separados por un espacio. */
function normalizeText(s: string): string {
  return foldText(s).replace(/[^a-z0-9ñ]+/g, " ").trim();
}

/*
 * "Ofertas destacadas": puntaje para avisar ofertas buenas aunque no sean algo que sigues.
 * Suma señales del texto (descuento, caída de precio, palabras), de la reacción del grupo
 * (reacciones y respuestas) y del historial (precio bajo el mínimo conocido).
 */

export type HotLevel = 0 | 1 | 2 | 3;

/** 0 = apagado, 1 = pocas, 2 = normal, 3 = muchas. Umbral de puntaje y tope de avisos por día. */
export const HOT_LEVELS: Record<Exclude<HotLevel, 0>, { label: string; minScore: number; dailyCap: number }> = {
  1: { label: "Pocas", minScore: 7, dailyCap: 5 },
  2: { label: "Normal", minScore: 5, dailyCap: 10 },
  3: { label: "Muchas", minScore: 4, dailyCap: 20 },
};

/** Minutos de vida: la que ya era buena al salir, y la que recién destacó por las reacciones del grupo. */
export const FRESH_MIN = 45;
export const CROWD_MIN = 180;
/** Desde cuántas reacciones y respuestas suman puntaje (con menos, la oferta vale lo mismo que al salir). */
export const CROWD_REACTIONS = 8;
export const CROWD_REPLIES = 3;
/** Reenvíos: en los canales casi nadie reacciona, pero la gente comparte lo que vale la pena. */
export const CROWD_FORWARDS = 8;

export interface HotGateInput {
  ageMin: number;
  /** Puntaje ahora, y el que tenía al salir (sin reacciones ni conversación). */
  score: number;
  bornScore: number;
  level: { minScore: number; dailyCap: number };
  /** Avisos ya enviados: últimas 24 h, últimas 6 h, y de este grupo en la última hora. */
  used24h: number;
  used6h: number;
  channel1h: number;
}

/**
 * ¿Se avisa AHORA? Los topes descartan, nunca dejan en fila: antes una oferta esperaba horas a que se liberara
 * un cupo y llegaba agotada. Las excepcionales pasan aunque el tope esté lleno (hasta 5 extra al día).
 */
export function hotGate(g: HotGateInput): boolean {
  const { minScore, dailyCap } = g.level;
  if (g.score < minScore) return false;
  if (g.ageMin > (g.bornScore >= minScore ? FRESH_MIN : CROWD_MIN)) return false;
  if (g.score >= minScore + 3) return g.used24h < dailyCap + 5 && g.channel1h < 4;
  // Repartidas en el día: que la madrugada no gaste los avisos de la tarde.
  return g.used24h < dailyCap && g.used6h < Math.ceil(dailyCap * 0.4) && g.channel1h < 2;
}

/** Palabras que suelen acompañar una oferta muy buena (se suman a las del usuario). */
export const HOT_WORDS = [
  "regalado",
  "regalada",
  "corran",
  "corre",
  "vuela",
  "volando",
  "ganga",
  "oferton",
  "preciazo",
  "baratisimo",
  "baratisima",
  "imperdible",
  "precio historico",
  "minimo historico",
  "se va a acabar",
  "quedan pocos",
  "quedan pocas",
  "ultimas unidades",
  "a luca",
  "🔥🔥",
];

export interface HotInput {
  text: string;
  prices: number[];
  discountPct?: number | null;
  flags: string[];
  reactions?: number;
  replies?: number;
  badReactions?: number;
  /** Reenvíos y vistas, lo normal en ese canal (reenvíos por vista) y cuánto más visto es que sus vecinos (1 = igual). */
  forwards?: number;
  views?: number;
  forwardRate?: number;
  viewsRatio?: number;
  /** Precios anteriores de este producto en los canales (ver prices.ts). */
  known?: { at: Date; price: number }[];
  /** Mínimo histórico conocido de la publicación enlazada, si la hay. */
  historicalMin?: number | null;
  /** Conversación en el chat: cuántos otros mensajes hablan de lo mismo en ±3 h. */
  buzz?: { count: number; word: string } | null;
  /** Personas que respondieron pidiendo el link ("link?", "¿dónde?", "¿qué tienda?"). */
  linkAsks?: number;
  /** El mensaje trae un link para comprar. */
  hasLink?: boolean;
  /** Fecha de hoy (para las pruebas): el historial del bot cuenta si es del último año. */
  today?: Date;
}

export interface HotResult {
  score: number;
  reasons: string[];
  /** Pesos que ahorra de verdad contra su precio más bajo comprobado (sin historial o genérico: no se sabe). */
  saved?: number;
}

function wordHits(text: string, words: string[]): string[] {
  const norm = ` ${normalizeText(text)} `;
  const raw = text.toLowerCase();
  const hits = new Set<string>();
  for (const w of words) {
    const nw = normalizeText(w);
    // Emojis u otros símbolos: se buscan tal cual; palabras: como palabra completa, sin tildes.
    if (!nw) {
      if (w && raw.includes(w)) hits.add(w);
    } else if (norm.includes(` ${nw} `)) hits.add(w);
  }
  return [...hits];
}

const DAY = 86_400_000;
const fmtCLP = (n: number) => `$${n.toLocaleString("es-CL")}`;

/**
 * Descuento real según el historial que trae el bot ("Precio histórico 📉 ..."): se compara el precio de hoy
 * con el MÁS BAJO del último año, no con el "antes" del mensaje (los bots lo toman de un día con el precio inflado:
 * "$189.900 → $18.990 (−90%)" cuando ya estuvo a $17.090).
 * - verified: el historial tiene 2+ precios del último año → realPct (puede ser ≤ 0: no es más barato que antes).
 * - Sin historial suficiente → undefined (no se puede comprobar).
 */
export function historyCheck(text: string, today = new Date(), known: { at: Date; price: number }[] = []): { realPct: number; refMin: number; refDate: Date; now: number } | undefined {
  const card = dealCard({ text });
  const now = card.now;
  if (now == null) return undefined;
  const recent = [...datedHistory(text), ...known].filter((h) => today.getTime() - h.at.getTime() <= 365 * DAY && h.at.getTime() <= today.getTime() + DAY);
  // El historial cuenta solo si trae algo más que el "antes" del mensaje.
  const distinct = new Set(recent.map((h) => h.price));
  if (recent.length < 2 || (distinct.size === 1 && card.before != null && distinct.has(card.before))) return undefined;
  const ref = recent.reduce((a, b) => (b.price < a.price ? b : a));
  const result = { realPct: Math.round((1 - now / ref.price) * 100), refMin: ref.price, refDate: ref.at, now };
  // Un historial que empieza hace pocos días no prueba que alguien pagó ese precio: el producto pudo publicarse
  // ya inflado (smartwatch a $413.898 desde que apareció, hace 4 días). Sirve para DESCARTAR ("ya estuvo más
  // barato"), no para CONFIRMAR: para eso su precio más antiguo tiene que tener al menos 3 semanas.
  const oldest = Math.min(...recent.map((h) => h.at.getTime()));
  if (result.realPct > 0 && today.getTime() - oldest < MIN_HISTORY_DAYS * DAY) return undefined;
  return result;
}

/** Antigüedad mínima (días) del precio más antiguo del historial del bot para confirmar un descuento. */
export const MIN_HISTORY_DAYS = 21;

/** Publicidad del propio canal ("Inscripción a VIP Premium… Canal de 40%, 60%, 80%"): no es una oferta. */
const CHANNEL_AD = /inscrib|suscr[ií]b|vip\s+premium|grupo\s+vip|canal(es)?\s+vip|planes?\s+vip/i;

/** Publicidad del canal. Con link a una tienda conocida es una oferta que solo trae esa frase al pie. */
export const isChannelAd = (text: string, storeLinks = 0) => !storeLinks && CHANNEL_AD.test(text);

/**
 * "Genérico Mousepad Gamer…": producto sin marca de un vendedor externo. Su precio anterior y su historial los pone el
 * mismo vendedor ($256.990 → $127.990 → $60.990 por un mousepad), así que no prueban nada.
 */
export function isGeneric(text: string): boolean {
  // Al comienzo del nombre: inicio de línea o después de un emoji o separador ("🚨 Lider 💥 Rank ⚠️ Genérico Mousepad…").
  return /(?:^|[^\p{L}\p{N}\s.,;:()"'-])\s*(?:marca\s*:?\s*)?gen[eé]ric[oa]s?(?!\p{L})/imu.test(text);
}

/**
 * Error de precio evidente: algo de $30.000 o más al 5 % de su valor o menos (un televisor a $1). Dura minutos, así que
 * pasa aunque no sea de sus categorías ni se parezca a sus gustos. Las palabras y categorías bloqueadas sí se respetan.
 */
export function isPriceGlitch(p: { text: string; prices: number[] }): boolean {
  const card = dealCard({ text: p.text });
  const now = card.now ?? (p.prices.length ? Math.min(...p.prices) : undefined);
  const before = card.before ?? datedHistory(p.text).reduce((m, h) => Math.max(m, h.price), 0);
  if (now == null || before < 30_000 || now > before * 0.05) return false;
  // "$4.990.000 → $129.990" casi siempre es un precio anterior inventado; y si ya estuvo a ese precio, no es un error.
  return now < 50_000 && (historyCheck(p.text)?.realPct ?? 1) > 0;
}

export function hotScore(p: HotInput, extraWords: string[] = []): HotResult {
  if (CHANNEL_AD.test(p.text)) return { score: 0, reasons: ["publicidad del canal"] };
  let score = 0;
  const reasons: string[] = [];

  // Descuento sobre un "precio anterior" inflado (p. ej. perfume de $1.900.990 "91% OFF" a $165.990): no cuenta.
  const lowest = p.prices.length ? Math.min(...p.prices) : undefined;
  // Casi regalado ($700 o menos) sí vale aunque sea genérico: ahí el riesgo es mínimo.
  const generic = isGeneric(p.text) && !(lowest != null && lowest <= 700);
  const inflated = generic ? "producto genérico, su precio anterior no prueba nada" : suspiciousDiscount(p.text, p.prices, p.discountPct ?? 0);
  const check = historyCheck(p.text, p.today, p.known);
  let d = inflated ? 0 : (p.discountPct ?? 0);
  if (inflated) reasons.push(`descuento dudoso: ${inflated}`);
  if (check && d > 0) {
    // Con historial: vale el descuento contra su precio más bajo reciente (nunca más que el anunciado).
    const dd = check.refDate;
    const when = `${String(dd.getDate()).padStart(2, "0")}/${String(dd.getMonth() + 1).padStart(2, "0")}`;
    if (check.realPct <= 0) reasons.push(`no es más barato que antes: estuvo a ${fmtCLP(check.refMin)} el ${when}`);
    else if (check.realPct < d - 5) reasons.push(`−${check.realPct}% real (estuvo a ${fmtCLP(check.refMin)} el ${when})`);
    d = Math.max(0, Math.min(d, check.realPct));
  } else if (!check && d >= 50 && p.prices.length >= 2 && !p.flags.includes("error_precio")) {
    // "Antes $X → ahora $Y" sin historial: no se puede comprobar que alguien pagó $X. El descuento solo no alcanza
    // para avisar, salvo que deje el producto casi regalado (los errores de precio reales: $597, $25).
    const now = dealCard({ text: p.text }).now ?? Math.min(...p.prices);
    // $700: un "$19.680 → $820" suele ser un pack de 24 comparado con una unidad, no un error de precio.
    if (!(d >= 85 && now <= 700)) {
      d = Math.min(d, 49);
      reasons.push("sin historial para comprobar el descuento");
    }
  }
  if (d >= 40) {
    // 90 % o más casi siempre es un error de precio (p. ej. $24.990 → $25).
    // 80 %+ ya es oferta destacada por sí sola en sensibilidad Normal.
    score += d >= 90 ? 6 : d >= 80 ? 5 : d >= 60 ? 3 : d >= 50 ? 2 : 1;
    if (!reasons.some((r) => r.startsWith(`−${d}% real`))) reasons.push(d >= 90 ? `−${d}% (¿error de precio?)` : `−${d}%`);
  }

  // Precio antes → después en el mismo mensaje (solo si hay 2 o 3 precios: con más suele ser una lista).
  // Si el mensaje trae historial, ya se midió arriba contra él (sus precios no son "antes → después").
  if (!inflated && historyStart(p.text) < 0 && p.prices.length >= 2 && p.prices.length <= 3) {
    const lo = Math.min(...p.prices);
    const hi = Math.max(...p.prices);
    const ratio = lo / hi;
    if (ratio <= 0.5 && (d < 40 || Math.round((1 - ratio) * 100) > d + 5)) {
      score += ratio <= 0.3 ? 3 : 2;
      reasons.push(`baja de precio de ${Math.round((1 - ratio) * 100)}%`);
    }
  }

  if (p.flags.includes("error_precio")) {
    score += 3;
    reasons.push("posible error de precio");
  }

  // El encabezado "Precio histórico" que ponen los bots no es la persona diciendo "¡precio histórico!".
  const hs = historyStart(p.text);
  const hits = wordHits(hs >= 0 ? p.text.slice(0, hs) : p.text, [...HOT_WORDS, ...extraWords]);
  if (hits.length) {
    score += Math.min(3, hits.length);
    reasons.push(`dice "${hits.slice(0, 2).join('", "')}"`);
  }

  // Reacciones, respuestas y conversación solo cuentan si el mensaje parece una oferta
  // (precio, descuento, link o palabra de oferta): si no, una charla animada pasaría por oferta.
  const asks = p.linkAsks ?? 0;
  // Si la gente pide el link, es que vale la pena: también cuenta como señal de oferta.
  const looksLikeDeal = p.prices.length > 0 || d > 0 || !!p.hasLink || hits.length > 0 || p.flags.includes("error_precio") || asks > 0;
  const r = looksLikeDeal ? (p.reactions ?? 0) : 0;
  if (r >= CROWD_REACTIONS) {
    score += r >= 30 ? 3 : r >= 15 ? 2 : 1;
    reasons.push(`${r} reacciones`);
  }
  const rep = looksLikeDeal ? (p.replies ?? 0) : 0;
  if (rep >= CROWD_REPLIES) {
    score += rep >= 10 ? 3 : rep >= 5 ? 2 : 1;
    reasons.push(`${rep} respuestas`);
  }

  // Reenvíos: solo si se comparte bastante más que lo normal de ese canal.
  const fw = looksLikeDeal ? (p.forwards ?? 0) : 0;
  if (fw >= CROWD_FORWARDS && p.views && fw / p.views >= 2.5 * (p.forwardRate ?? 0)) {
    score += fw >= 40 ? 3 : fw >= 20 ? 2 : 1;
    reasons.push(`${fw} personas la reenviaron`);
  }
  if (looksLikeDeal && (p.viewsRatio ?? 0) >= 1.8) {
    score += 1;
    reasons.push("más vista que lo normal en su canal");
  }
  const bad = p.badReactions ?? 0;
  if (bad >= 3 && bad >= (p.reactions ?? 0)) {
    score -= 4;
    reasons.push(`${bad} reacciones negativas`);
  }

  if (asks > 0) {
    score += asks >= 3 ? 4 : asks === 2 ? 3 : 2;
    reasons.push(asks === 1 ? "alguien pidió el link" : `${asks} personas pidieron el link`);
  }

  if (looksLikeDeal && p.buzz && p.buzz.count >= 4) {
    // Señal fuerte en chats: varias personas comentando el mismo producto en poco rato.
    score += p.buzz.count >= 7 ? 5 : 4;
    reasons.push(`${p.buzz.count} mensajes hablando de "${p.buzz.word}"`);
  }

  if (generic) {
    // Ni su mínimo histórico cuenta.
  } else if (check && check.realPct >= 15) {
    score += 3;
    reasons.push("bajo su precio más bajo del último año");
  } else if (p.historicalMin && p.prices.length) {
    const lo = check?.now ?? Math.min(...p.prices);
    if (lo <= p.historicalMin * 0.98) {
      score += 3;
      reasons.push("bajo su mínimo histórico");
    }
  }

  // Si ya estuvo a ese precio (o menos) hace días, es su precio normal, no un error.
  const nowPrice = dealCard({ text: p.text }).now ?? lowest;
  const usual = (check && check.realPct <= 0) || (nowPrice != null && p.known?.some((h) => h.price <= nowPrice));
  if (isPriceGlitch(p) && !usual) {
    score = Math.max(score, 0) + 8;
    reasons.unshift("casi seguro un error de precio");
  } else if (lowest != null && lowest < 100) {
    // "$3.790 -> $39": el porcentaje es enorme, pero es una cosa chica.
    score = Math.min(score, 3);
  }

  const saved = !generic && !inflated && check && check.realPct > 0 ? check.refMin - check.now : undefined;
  return { score, reasons, ...(saved && { saved }) };
}

/** Huella para no avisar la misma oferta repetida en varios grupos: primer link de tienda o el inicio del texto. */
export function dealFingerprint(text: string, storeUrls: string[]): string {
  if (storeUrls[0]) return `u:${storeUrls[0]}`;
  const words = normalizeText(text.replace(/https?:\/\/\S+/g, " "))
    .split(" ")
    .filter((w) => w.length > 2)
    .slice(0, 10);
  return `t:${words.join(" ")}`;
}

/** Palabras de chat que no dicen de qué producto se habla. */
export const CHAT_STOP = new Set(
  "tarjeta tarjetas credito debito banco bancos cuenta cuentas cuota cuotas mach tenpo mercadopago pago pagar pagando beneficio beneficios mantencion comision hola gracias alguien sabe tienen tiene donde cuando ahora todavia aun igual pero porque para como esta estan esto esta este eso cual cuales mismo misma hace hacer sale salio llego llegan compre compra comprar pedido pedi precio precios oferta ofertas descuento link tienda tiendas envio despacho stock queda quedan otra otro todos todas nada algo mucho muy bien buen buena malo mala jaja jajaja jajajaja cupon cupones cuponcito codigo codigos code creo parece puede pueden sirve dale bueno chile pesos lucas luca black friday cyber grupo grupos vip canal comunidad admin admins telegram whatsapp mensaje mensajes gente dscto dcto descto historial anterior anteriore precio off falabella paris ripley lider tottus jumbo santa isabel sodimac easy hites abcdin lapolar polar pcfactory mercadolibre mercado libre aliexpress amazon temu shein preunic salcobrand cruzverde ahumada knasta solotodo unimarc walmart producto productos vendedor vendedores navidad feliz buenas algun alguna algunos vecina vecinas vecino vecinos".split(" "),
);

function topicWords(text: string): Set<string> {
  return new Set(
    normalizeText(text.replace(/https?:\/\/\S+/g, " "))
      .split(" ")
      .filter((w) => w.length >= 5 && !/^\d+$/.test(w) && !CHAT_STOP.has(w))
      // Plural simple → singular ("cepillos" = "cepillo", "bloqueadores" = "bloqueador").
      .map((w) => w.replace(/(es|s)$/, "")),
  );
}

/** Ficha de oferta (bot o persona que la pega): link, rebaja "$X -> $Y" o varios precios. No es gente conversando. */
const isDealCard = (text: string) => /https?:\/\/|->|→|➡/.test(text) || (text.match(/\$\s?\d/g)?.length ?? 0) >= 2;

/**
 * "Se está hablando de esto": para cada mensaje de un chat, cuántos OTROS mensajes escritos por gente en ±3 h
 * comparten una palabra de producto con él. Se ignoran palabras que aparecen en más del 35 % de los
 * mensajes del período (temas de todo el día, como el nombre de la tienda del evento).
 */
export function chatBuzz(posts: { id: number; text: string; postedAt: Date }[], windowMs = 3 * 3_600_000): Map<number, { count: number; word: string }> {
  const words = posts.map((p) => topicWords(p.text));
  const talk = posts.map((p) => !isDealCard(p.text));
  const freq = new Map<string, number>();
  for (const ws of words) for (const w of ws) freq.set(w, (freq.get(w) ?? 0) + 1);
  const maxFreq = Math.max(4, Math.ceil(posts.length * 0.35));
  const out = new Map<number, { count: number; word: string }>();
  posts.forEach((p, i) => {
    let best = { count: 0, word: "" };
    for (const w of words[i]!) {
      if ((freq.get(w) ?? 0) > maxFreq) continue;
      let n = 0;
      posts.forEach((q, j) => {
        if (j !== i && talk[j] && Math.abs(q.postedAt.getTime() - p.postedAt.getTime()) <= windowMs && words[j]!.has(w)) n++;
      });
      if (n > best.count) best = { count: n, word: w };
    }
    if (best.count) out.set(p.id, best);
  });
  return out;
}

/** ¿El mensaje pide el link o dónde está la oferta? ("link?", "pásame el link", "¿dónde?", "¿en qué tienda?"). */
export function isLinkAsk(text: string): boolean {
  const t = foldText(text).replace(/[¿¡]/g, "").trim();
  if (t.length > 60 || /https?:\/\//.test(t)) return false;
  return /(^|\s)(el\s+)?(link|enlace|url)\s*\?|link\s*(pls|plis|please|porfa|x\s*fa|por\s*fa)|(pasa(me|n)?|manda(me|n)?|comparte(n)?|tienes|tiene|hay|deja(me|n)?|muestra(me|n)?)\s+(el\s+|un\s+|directo\s+del\s+)?(link|enlace)|^d[oó]nde\s*\?|donde\s+(es|esta|sale|lo|la)\b.*\?|en\s+que\s+(tienda|pagina|web|app)|^(que|cual)\s+tienda/.test(t);
}

/**
 * En un chat: cuántas personas pidieron el link de cada mensaje. Cuenta la respuesta directa (reply) o, si no
 * responde a nada, la oferta más reciente del mismo chat en los 15 min anteriores. Máx. un pedido por mensaje.
 */
export function linkAsksByPost(
  posts: { id: number; externalId: number; text: string; postedAt: Date; replyTo?: number | null; isOffer: boolean }[],
): Map<number, number> {
  const byExt = new Map(posts.map((p) => [p.externalId, p]));
  const sorted = [...posts].sort((a, b) => a.postedAt.getTime() - b.postedAt.getTime());
  const out = new Map<number, number>();
  sorted.forEach((p, i) => {
    if (!isLinkAsk(p.text)) return;
    let target = p.replyTo ? byExt.get(p.replyTo) : undefined;
    if (!target) {
      for (let j = i - 1; j >= 0; j--) {
        const q = sorted[j]!;
        if (p.postedAt.getTime() - q.postedAt.getTime() > 15 * 60_000) break;
        if (q.isOffer && !isLinkAsk(q.text)) {
          target = q;
          break;
        }
      }
    }
    if (target && target.id !== p.id) out.set(target.id, (out.get(target.id) ?? 0) + 1);
  });
  return out;
}

/**
 * Precio máximo razonable por categoría (CLP). Un "precio anterior" sobre esto casi siempre es un precio
 * de lista inflado para mostrar un descuento grande (no un precio real al que se vendió).
 */
const PRICE_CAP: Partial<Record<DealCategory, number>> = {
  ropa_interior: 150_000,
  ropa: 1_200_000,
  calzado: 500_000,
  belleza: 400_000,
  perfumes: 400_000,
  salud: 300_000,
  supermercado: 300_000,
  mascotas: 300_000,
  juguetes: 800_000,
};

/**
 * ¿El descuento parece calculado sobre un precio inflado? Devuelve el motivo, o undefined si se ve real.
 * - Precio anterior imposible para la categoría (perfume de $1,9 millones).
 * - 85 %+ de descuento que deja el producto todavía sobre $50.000: los errores de precio reales lo dejan
 *   casi regalado ($597, $25); un "91 % OFF" a $165.990 casi siempre es un precio anterior inflado.
 */
export function suspiciousDiscount(text: string, prices: number[], discountPct: number): string | undefined {
  if (prices.length < 2 && discountPct < 85) return undefined;
  const now = Math.min(...prices);
  const before = Math.max(...prices);
  // Con capacidad en GB/TB es tecnología (un "Razr color café" no es supermercado): sin tope por categoría.
  const cats = /\d\s?(gb|tb)\b/i.test(text) ? [] : dealCategories(text);
  const caps = cats.map((c) => PRICE_CAP[c]).filter((n): n is number => n != null);
  // Solo si TODAS las categorías detectadas tienen tope (un "perfume + notebook" no se juzga).
  if (caps.length && caps.length === cats.length && before > Math.max(...caps)) return "el precio anterior parece inflado";
  const pct = discountPct || (before > 0 ? Math.round((1 - now / before) * 100) : 0);
  if (pct >= 85 && now >= 50_000) return "el precio anterior parece inflado";
  return undefined;
}
