import { bankName } from "../coupon-hunt";
import { foldText } from "../search";

/*
 * BIN (6 primeros dígitos de una tarjeta) que los grupos publican para decir QUÉ TARJETAS APLICAN a un descuento
 * bancario ("válido para tarjetas que empiecen con 4567 89"). El BIN solo identifica al banco y al tipo de tarjeta:
 * no es un dato personal. Sirve para que cada persona revise si SU tarjeta aplica.
 *
 * Protecciones:
 * - Nunca se toman más de 6 dígitos: si después vienen más números (una tarjeta completa), se ignora todo.
 * - Mensajes con vocabulario de fraude de tarjetas (CVV, "gen", "lives"...) se descartan enteros.
 */

export interface FoundBin {
  bin: string;
  /** Banco o tarjeta que nombra el mensaje (si lo nombra). */
  bank?: string;
  /** Línea del mensaje que explica el descuento. */
  benefit?: string;
}

/** Vocabulario de fraude con tarjetas: el mensaje entero se ignora. */
const CARDING = /\b(cvv2?|ccv|cvc|gen|generador|generar tarjetas|lives?|ccs?|carding|extrapola\w*|fullz|dumps?|checker|fecha de (venc\w*|exp\w*))\b/;

/** Palabras que indican que se habla de los primeros dígitos de una tarjeta. */
const BIN_CONTEXT = /\bbin(es)?\b|primeros? (6|seis) (digitos|numeros)|(empiece|empiecen|empieza|empiezan|comience|comiencen|comienza|comienzan|inicie|inicien|inician|parten|parta|partan) (con|por|en)/;

/** Y que es un descuento o beneficio bancario. */
const DISCOUNT_CONTEXT = /descuento|dcto|dscto|promo|beneficio|aplica|cuotas|cashback|%|tarjeta|banco/;

/** 4 + 2 dígitos (con o sin separador), seguidos opcionalmente de X/* como relleno. */
const BIN_RE = /(?<![\d$.,])([2-6]\d{3})[\s.-]?(\d{2})((?:[\s-]?[xX*•]{1,4}){0,4})/g;

export function extractBins(text: string): FoundBin[] {
  const f = foldText(text);
  if (CARDING.test(f) || !BIN_CONTEXT.test(f) || !DISCOUNT_CONTEXT.test(f)) return [];
  const lines = text.split(/\n+/);
  const wholeBank = detectBank(text);
  const out = new Map<string, FoundBin>();
  for (const line of lines) {
    for (const m of line.matchAll(BIN_RE)) {
      const after = line.slice((m.index ?? 0) + m[0].length);
      // Más dígitos pegados (o tras un espacio/guión): es un número más largo (tarjeta completa, teléfono, precio).
      if (/^[\s.-]?\d/.test(after)) continue;
      // "456789%" o "4567,89": no es un BIN.
      if (/^\s?%/.test(after) || /^[.,]\d/.test(after)) continue;
      const bin = `${m[1]}${m[2]}`;
      if (out.has(bin)) continue;
      out.set(bin, {
        bin,
        bank: detectBank(line) ?? wholeBank,
        benefit: benefitLine(lines, line),
      });
    }
  }
  return [...out.values()].slice(0, 20);
}

/** Banco o tarjeta conocida en el texto. */
export function detectBank(text: string): string | undefined {
  const name = bankName(text);
  return name === text.trim() ? undefined : name;
}

function benefitLine(lines: string[], binLine: string): string | undefined {
  const withDiscount = (l: string) => /\d{1,2}\s?%|cuotas? sin inter|\$\s?\d|descuento|dcto/i.test(foldText(l));
  const pick = withDiscount(binLine) ? binLine : lines.find(withDiscount);
  if (!pick) return undefined;
  // Sin los números de BIN en la línea guardada (ya van aparte).
  return pick
    .replace(BIN_RE, "")
    .replace(/[*_~`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140) || undefined;
}

/** ¿Este BIN corresponde a los primeros dígitos que escribió la persona? (comparación local, nada se envía). */
export function binMatches(bin: string, typed: string): boolean {
  const d = typed.replace(/\D/g, "").slice(0, 6);
  return d.length >= 4 && bin.startsWith(d);
}
