import { foldText, isMeasureToken, isRefurbished, tokenize, type ParsedQuery } from "../search";
import type { OwnHistory } from "./prices";

/*
 * Historial en el buscador: ¿el producto de una tienda es el mismo que publicó un canal? Estricto en modelo, medida y
 * versión; tolerante en cómo se escribe ("128GB" = "128 GB") y en el color. Ante la duda, no se muestra nada.
 */

const COLORS =
  "negro blanco rojo azul verde gris rosado amarillo morado celeste naranjo cafe beige dorado plateado turquesa burdeo lila crema black white blue red green grey gray pink silver graphite grafito midnight natural titanio";
const NOISE = new Set(
  `${COLORS} color marca generico oficial distribuidor autorizado garantia chile producto modelo smartphone libre liberado desbloqueado 5g 4g lte wifi bluetooth inalambrico inalambrica digital electrico electrica unidad unidades oferta descuento dcto off falabella paris ripley lider hites jumbo sodimac tottus easy`.split(" "),
);
/** Cambian el producto: tienen que estar en los dos o en ninguno. */
const EXACT = "pro max plus mini ultra lite fe se neo slim kit repuesto funda carcasa estuche cargador cable soporte filtro correa control papel bolsa tapa mujer hombre nino bebe".split(" ");

const COLOR_SET = new Set(COLORS.split(" "));
const colorsOf = (title: string) => [...new Set(tokenize(title).filter((t) => COLOR_SET.has(t)))].sort().join(" ");

export function sameOffer(a: { title: string; brand?: string | null }, b: { title: string; brand?: string | null }): boolean {
  if (isRefurbished(a.title) !== isRefurbished(b.title)) return false;
  const tokens = (x: { title: string; brand?: string | null }) => new Set(tokenize(`${x.title} ${x.brand ?? ""}`).filter((t) => !NOISE.has(t)));
  const ta = tokens(a);
  const tb = tokens(b);
  if (EXACT.some((w) => ta.has(w) !== tb.has(w))) return false;
  const pick = (s: Set<string>, f: (t: string) => boolean) => [...s].filter(f).sort();
  // Código de fabricante compartido ("whch720n", "un55du7000"): es el mismo, salvo que la medida diga otra cosa.
  const codes = pick(ta, (t) => t.length >= 6 && /[a-z]/.test(t) && /\d/.test(t) && !isMeasureToken(t));
  if (codes.some((c) => tb.has(c))) {
    const ma = pick(ta, isMeasureToken);
    const mb = pick(tb, isMeasureToken);
    return !ma.length || !mb.length || ma.some((m) => mb.includes(m));
  }
  const numbers = (s: Set<string>) => pick(s, (t) => /\d/.test(t)).join(" ");
  if (numbers(ta) !== numbers(tb)) return false;
  // El color no cambia el producto si hay un modelo ("Duramo RC2 azul"); sin modelo puede ser parte del nombre ("Cloud Pink").
  const hasModel = [...ta].some((t) => /\d/.test(t) && !isMeasureToken(t));
  if (!hasModel && colorsOf(a.title) !== colorsOf(b.title)) return false;
  const common = [...ta].filter((t) => tb.has(t)).length;
  const small = Math.min(ta.size, tb.size);
  return small >= 3 && common / small >= 0.85 && common / Math.max(ta.size, tb.size) >= 0.6;
}

/** Palabras para buscar mensajes en la base (sin tildes, sin plural, máx. 4): el filtro fino es `sameOffer`. */
export function mentionWords(q: ParsedQuery): string[] {
  const words = foldText(q.raw)
    .split(/[^a-z0-9]+/)
    .filter((w) => (/\d/.test(w) ? w.length >= 2 : w.length >= 3) && !["con", "para", "por", "los", "las", "del", "una", "sin"].includes(w))
    .map((w) => (/\d/.test(w) || w.length < 5 ? w : w.replace(/(es|s)$/, "")));
  return [...new Set(words)].sort((a, b) => b.length - a.length).slice(0, 4);
}

export interface SeenVerdict {
  tone: "deal" | "caution";
  text: string;
}

const clp = (n: number) => `$${n.toLocaleString("es-CL")}`;
const dm = (d: Date) => `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}`;

/** Qué decir en el buscador: precio de hoy contra el mejor que publicaron los canales. */
export function seenVerdict(now: number | undefined, h: Pick<OwnHistory, "min" | "minAt" | "days"> | undefined): SeenVerdict | undefined {
  if (!now || !h) return undefined;
  // Muy por debajo de hoy: error de precio u otro formato, salvo que se haya visto varios días.
  if (h.min < now * (h.days >= 4 ? 0.25 : 0.4)) return undefined;
  // Muy por encima de hoy: "Charge 6" a menos de la mitad de lo normal suele ser una copia u otro producto. No se felicita.
  if (now < h.min * 0.6) return undefined;
  const when = `${clp(h.min)} el ${dm(h.minAt)}`;
  if (now < h.min * 0.99) return { tone: "deal", text: `Más barato que en tus canales: lo mejor fue ${when}` };
  if (now <= h.min * 1.01) return { tone: "deal", text: `Igual a su mejor precio en tus canales (${dm(h.minAt)})` };
  return { tone: "caution", text: `En tus canales estuvo a ${when} (${Math.round((1 - h.min / now) * 100)}% menos)` };
}
