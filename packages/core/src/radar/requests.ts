import { foldText, matchesQuery, parseQuery } from "../search";

/*
 * Pedidos en lenguaje normal: "avísame si sale una freidora bajo $40.000", "busco ps5 hasta 400 lucas".
 * Sin IA: un verbo de pedido, el producto y, si lo dice, el precio máximo.
 */

export interface DealRequest {
  query: string;
  maxPrice?: number;
}

const ASK = /^(?:hola[\s,!.]*)?(?:por\s*fa(?:vor)?[\s,]*)?(?:me\s+)?(?:av[ií]s[ae](?:me|s)?|notif[ií]came|vig[ií]la(?:me)?|b[uú]sca(?:me)?|busco|necesito|quiero|ando\s+buscando|estoy\s+buscando)\b[\s,:]*/i;
const MAX = /(?:\b(?:a|por|que\s+cueste|que\s+est[eé]|con\s+precio)\s+)?\b(?:bajo|debajo\s+de|menos\s+de|menor(?:es)?\s+a|inferior\s+a|hasta|m[aá]x(?:imo)?(?:\s+de)?|no\s+m[aá]s\s+de|tope(?:\s+de)?)\s+(?:los\s+|las\s+)?\$?\s*(\d[\d.,]*)\s*(k|mil|lucas?|millon(?:es)?|mill[oó]n)?\b(?:\s*pesos)?/i;
/** "cuando salga una", "si hay", "por si aparece"… hasta tres seguidas ("cuando haya una oferta de"). */
const FILLER = /^(?:(?:cuando|si|por\s+si|que|apenas)\s+|(?:salgan?|salen?|haya|hay|aparezcan?|aparecen?|vean?|veas|encuentr\w+|publiquen|bajen?|baja|esten?|esta|llegue)\s+|(?:una?|unos|unas|el|la|los|las|algun[ao]?s?|algo|de|del|buen[ao]?s?|ofertas?|descuentos?|en|con|para\s+mi)\s+)/i;

export function parseClp(num: string, unit = ""): number | undefined {
  const u = foldText(unit);
  // "1,5 millones" usa coma decimal; en lo demás, puntos y comas separan miles.
  if (/^millon/.test(u)) {
    const n = Number(num.replace(",", ".")) * 1_000_000;
    return n > 0 && n <= 100_000_000 ? n : undefined;
  }
  const n = Number(num.replace(/[.,]+$/, "").replace(/[.,]/g, "")) * (/^(k|mil|luca)/.test(u) ? 1000 : 1);
  return n >= 500 && n <= 100_000_000 ? n : undefined;
}

export function parseRequest(text: string): DealRequest | undefined {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length > 140 || !ASK.test(t) || /https?:/i.test(t) || /\b(cup[oó]n(es)?|bin|d[ií]gitos)\b/i.test(t)) return undefined;
  let rest = t.replace(ASK, "");
  const m = rest.match(MAX);
  const maxPrice = m ? parseClp(m[1]!, m[2]) : undefined;
  // Un precio que no se entiende ("bajo 3"): mejor no adivinar.
  if (m && !maxPrice) return undefined;
  if (m) rest = rest.replace(m[0], " ");
  rest = rest.replace(/[¿?¡!".,;:()]+/g, " ").replace(/\s+/g, " ").trim();
  for (let i = 0; i < 8 && FILLER.test(`${rest} `); i++) rest = `${rest} `.replace(FILLER, "").trim();
  rest = rest.replace(/\s+(por\s*fa(vor)?|gracias|porfis)$/i, "").trim();
  return cleanRequest(rest, maxPrice);
}

/** Valida un pedido ya separado (formulario de la web). */
export function cleanRequest(query: string, maxPrice?: number): DealRequest | undefined {
  const q = query.replace(/\s+/g, " ").trim().slice(0, 60);
  // Solo números (o el número de una tarjeta) no es un producto.
  if (!parseQuery(q).tokens.some((w) => /[a-z]{2,}/.test(w)) || /\d(?:[ -]?\d){7}/.test(q)) return undefined;
  return { query: q, ...(maxPrice && { maxPrice }) };
}

/** ¿Esta oferta cumple el pedido? Con precio máximo, el mensaje tiene que decir el precio. */
export function matchesRequest(r: DealRequest, offer: { title?: string | null; price?: number | null; store?: string | null }): boolean {
  if (!offer.title) return false;
  if (r.maxPrice && (offer.price == null || offer.price > r.maxPrice)) return false;
  return matchesQuery(parseQuery(r.query), offer.title, offer.store ?? undefined);
}
