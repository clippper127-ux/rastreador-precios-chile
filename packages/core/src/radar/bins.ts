import { bankName } from "../coupon-hunt";
import { foldText } from "../search";
import { detectStore } from "./coupons";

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
  /** Tienda (solo en `findBins`, que también mira la pregunta). */
  store?: string;
  type?: CardType;
  tier?: CardTier;
}

export const CARD_TYPES = { credito: "Crédito", debito: "Débito", prepago: "Prepago" } as const;
export const CARD_TIERS = { black: "Black", signature: "Signature", infinite: "Infinite", platinum: "Platinum", gold: "Gold", elite: "Elite", legend: "Legend", worldmember: "WorldMember", clasica: "Clásica" } as const;
export type CardType = keyof typeof CARD_TYPES;
export type CardTier = keyof typeof CARD_TIERS;

/** Crédito/débito/prepago y categoría, si el mensaje las nombra ("bci credito black"). */
export function cardCategory(text: string): { type?: CardType; tier?: CardTier } {
  const f = foldText(text);
  // "TC" y "TD": tarjeta de crédito y de débito.
  const debit = /\b(debito|td)\b/.test(f);
  const credit = /\b(credito|tc)\b/.test(f);
  const type = debit || /cuenta rut/.test(f) ? "debito" : /\bprepago\b/.test(f) ? "prepago" : credit ? "credito" : undefined;
  const tier = (
    [
      ["infinite", /\binfinite\b/],
      ["signature", /\bsignature\b/],
      ["black", /\bblack\b(?! (friday|week|days?))/],
      ["platinum", /\bplatin(um|o)\b/],
      ["gold", /\bgold\b/],
      ["elite", /\belite\b/],
      ["legend", /\blegends?\b/],
      ["worldmember", /\bworl?d ?member\b/],
      ["clasica", /\b(clasica|classic)\b/],
    ] as const
  ).find(([, re]) => re.test(f))?.[0];
  // Con "crédito o débito" en el mismo mensaje no se puede saber cuál es.
  const both = debit && credit;
  return { ...(type && !both && { type }), ...(tier && { tier }) };
}

/** Vocabulario de fraude con tarjetas: el mensaje entero se ignora. */
const CARDING = /\b(cvv2?|ccv|cvc|gen|generador|generar tarjetas|lives?|ccs?|carding|extrapola\w*|fullz|dumps?|checker|fecha de (venc\w*|exp\w*))\b/;

/** Palabras que indican que se habla de los primeros dígitos de una tarjeta. */
const BIN_CONTEXT = /\bbin(es)?\b|primeros? (6|seis) (digitos|numeros)|(6|seis) primeros|primeros (digitos|numeros)|\b(los|con|estos|solo) (6 |seis )?digitos\b|(empiece|empiecen|empieza|empiezan|comience|comiencen|comienza|comienzan|inicie|inicien|inician|parten|parta|partan) (con|por|en)/;

/** Y que es un descuento o beneficio bancario. */
const DISCOUNT_CONTEXT = /descuento|dcto|dscto|promo|beneficio|aplica|cupon|funciona|cuotas|cashback|%|tarjeta|banco/;

/** 4 + 2 dígitos (con o sin separador), seguidos opcionalmente de X/* como relleno. */
const BIN_RE = /(?<![\d$.,])([2-6]\d{3})[\s.-]?(\d{2})((?:[\s-]?[xX*•]{1,4}){0,4})/g;

export function extractBins(text: string): FoundBin[] {
  const f = foldText(text);
  if (CARDING.test(f) || VERIFICATION.test(f) || !BIN_CONTEXT.test(f) || !DISCOUNT_CONTEXT.test(f)) return [];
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
        ...cardCategory(line === text ? text : `${line}\n${lines.length <= 4 ? text : ""}`),
      });
    }
  }
  return [...out.values()].slice(0, 20);
}

/** Códigos de verificación o seguimiento de 6 dígitos: no son tarjetas. */
const VERIFICATION = /verificaci|codigo de (6|seis)|\botp\b|\bpedido\b|seguimiento|\borden\b/;

/** La pregunta a la que se responde con un BIN: habla de tarjetas, de los dígitos o pide un cupón. */
const ASKS = /digitos|\bbin(es)?\b|primeros? numeros|\btarjetas?\b|\bcupon|\bdcto\b|\bdescuento/;
const ABOUT_CARD = /digitos|\bbin(es)?\b|primeros? numeros|\btarjetas?\b/;

/**
 * BIN de un mensaje mirando también la conversación: en los grupos alguien pregunta "¿tienen cupón BCI para Varsovienne?"
 * y otra persona responde solo "456789 30%". `before` = mensajes previos del mismo chat, del más cercano al más lejano
 * (primero el mensaje al que responde, si se sabe).
 */
export function findBins(text: string, before: string[] = []): FoundBin[] {
  const own = extractBins(text);
  const asked = before.find((b) => {
    const f = foldText(b);
    return !CARDING.test(f) && (ASKS.test(f) || !!detectBank(b));
  });
  if (own.length) {
    // "Solo con los dígitos funciona 456789": el banco y la tienda están en la pregunta.
    if (text.length > 160) return own;
    return own.map((b) => complete(b, text, asked));
  }
  const f = foldText(text);
  if (text.length > 120 || CARDING.test(f) || VERIFICATION.test(f) || /https?:/.test(f)) return [];
  // Ficha de un producto ("Zapatilla Puma 397462 $64.990 -> $26.990"): el número es su código.
  if (/leido de la imagen/.test(f) || /\$\s?[\d.]+\s*(->|→)/.test(text)) return [];
  const found: string[] = [];
  for (const m of text.matchAll(BIN_RE)) {
    const after = text.slice((m.index ?? 0) + m[0].length);
    if (/^[\s.-]?\d{3}/.test(after) || /^\d/.test(after) || /^\s?%/.test(after) || /^[.,]\d/.test(after)) continue;
    const bin = `${m[1]}${m[2]}`;
    // "459990", "250000": precio escrito sin punto. "4567.89" tampoco es un BIN.
    if (/(990|900|000|490)$/.test(bin) || /\d\.\d/.test(m[0]) || /^\s?(pesos|lucas|clp|puntos|millas)/i.test(after)) continue;
    if (!found.includes(bin)) found.push(bin);
  }
  if (!found.length || found.length > 6) return [];
  // Sin una pregunta sobre tarjetas o cupones (ni un banco en el mensaje), un número suelto no se toma.
  if (!asked && !ABOUT_CARD.test(f) && !detectBank(text)) return [];
  return found.map((bin) => complete({ bin }, text, asked));
}

/** "¿Alguien comparte sus 6 números de BCI para descuento?" pide, no dice qué descuento es: solo vale si trae la cifra. */
const HAS_AMOUNT = /\d{1,2}\s?%|\$\s?\d|\d+\s?cuotas|cuotas? sin inter/i;

function complete(b: FoundBin, text: string, asked: string | undefined): FoundBin {
  const mine = cardCategory(text);
  const theirs = asked ? cardCategory(asked) : {};
  const clean = text.replace(BIN_RE, "").replace(/\s+/g, " ").trim();
  const benefit = b.benefit ?? (/\d{1,2}\s?%|\$\s?\d/.test(clean) ? clean.slice(0, 140) : asked && HAS_AMOUNT.test(asked) ? benefitLine(asked.split(/\n+/), "") : undefined);
  const out: FoundBin = {
    bin: b.bin,
    bank: b.bank ?? detectBank(text) ?? (asked ? detectBank(asked) : undefined),
    benefit,
    store: storeInTalk(text) ?? (asked ? storeInTalk(asked) : undefined),
    type: b.type ?? mine.type ?? theirs.type,
    tier: b.tier ?? mine.tier ?? theirs.tier,
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined)) as unknown as FoundBin;
}

const NOT_A_STORE = /^(alguien|ustedes|todos|compartir|compra|compras|descuento|tarjeta|tarjetas|credito|debito|favor|saber|chile|santiago|linea|tienda|tiendas|navidad|regalo|regalos|ropa|comida|casa|semana|manana|cupon|digitos|numeros|banco|cualquier|amigo|amiga|ahora|despues|siempre)$/;

/** Tienda conocida, o el nombre al final de "¿alguien tiene cupón para Tal?". */
function storeInTalk(text: string): string | undefined {
  const known = detectStore(text);
  // "Falabella" por "CMR" no dice en qué tienda sirve.
  if (known && !(known === "Falabella" && !/falabella/.test(foldText(text)))) return known;
  const name = foldText(text).match(/\b(?:para|en)\s+(?:la\s+|el\s+)?([a-z]{5,20})\s*[^a-z0-9]*$/)?.[1];
  if (!name || NOT_A_STORE.test(name) || /(ar|er|ir|arlo|arla|erlo|irlo)$/.test(name) || detectBank(name)) return undefined;
  return name.charAt(0).toUpperCase() + name.slice(1);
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

/** "Me sirvió" / "no pasó" dicho en el grupo sobre un BIN recién publicado. `undefined`: no opina (o pregunta). */
export function binVerdict(text: string): boolean | undefined {
  const t = foldText(text).trim();
  if (t.length > 90 || /[?¿]|https?:/.test(t)) return undefined;
  if (/\bno (?:me |lo |la |les |nos )?(?:funciono|funciona|sirvio|sirve|paso|pasa|resulto|resulta|aplico|aplica|tomo|toma|acepta|acepto)\b|\b(?:invalid[oa]|rechaz\w+|ya no (?:sirve|funciona|pasa))\b/.test(t)) return false;
  // "Te paso el dato" es compartir, no opinar: "paso" solo cuenta con "me/si/lo" delante.
  if (/\b(?:funciono|funciona|sirvio|resulto|aplico)\b|\b(?:me|si|lo) paso\b(?! (?:el|un|la|por|a)\b)|\bprobado y\b/.test(t)) return true;
  return undefined;
}

/** Red de la tarjeta según el primer dígito. */
export function cardNetwork(bin: string): string | undefined {
  return bin[0] === "4" ? "Visa" : bin[0] === "5" || bin[0] === "2" ? "Mastercard" : /^3[47]/.test(bin) ? "American Express" : undefined;
}

/** Busca por banco, tipo, categoría o red ("bci gold", "cmr elite", "debito"). Entiende otros nombres: "falabella" y "cmr" son el mismo banco. */
export function binSearch(b: { bank: string | null; bin: string; type: CardType | null; tier: CardTier | null }, query: string): boolean {
  const text = foldText([b.bank, b.type && CARD_TYPES[b.type], b.tier && CARD_TIERS[b.tier], cardNetwork(b.bin)].filter(Boolean).join(" "));
  const words = foldText(query).split(/\s+/).filter(Boolean);
  if (words.every((w) => text.includes(w) || (b.bank !== null && w.length >= 3 && bankName(w) === b.bank))) return true;
  // Nombres de varias palabras ("cuenta rut"), si no pidió además un tipo o categoría que este no tiene.
  const asked = cardCategory(query);
  return b.bank !== null && bankName(query) === b.bank && (!asked.type || asked.type === b.type) && (!asked.tier || asked.tier === b.tier);
}

/** BIN escrito a mano: exactamente 6 dígitos (si hay más, se rechaza: podría ser la tarjeta completa). */
export function parseBin(typed: string): string | undefined {
  const d = typed.replace(/[\s-]/g, "");
  return /^[2-6]\d{5}$/.test(d) ? d : undefined;
}

/** ¿Este BIN corresponde a los primeros dígitos que escribió la persona? (comparación local, nada se envía). */
export function binMatches(bin: string, typed: string): boolean {
  const d = typed.replace(/\D/g, "").slice(0, 6);
  return d.length >= 4 && bin.startsWith(d);
}
