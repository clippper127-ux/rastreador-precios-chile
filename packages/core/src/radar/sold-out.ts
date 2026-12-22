/*
 * "Se agotó" dicho por personas en los grupos. Ante la duda NO cuenta: es peor perder una oferta viva
 * que recibir una agotada.
 */
const SOLD = /(?<!\p{L})(?:agotad[oa]s?|sin stock|no (?:hay|queda|quedan|tiene|tienen) (?:m[aá]s )?(?:stock|unidades)|ya no (?:hay|quedan?)|se (?:acab[oó]|acabaron|agot[oó]|agotaron)|vol[oó]|volaron)(?!\p{L})/iu;
/** Preguntas, avisos de que queda poco, o solo una talla/color/cupón. */
const DOUBT = /[?¿]|(?<!\p{L})(?:casi|antes|pronto|por agotar\p{L}*|tallas?|n[uú]mero|colou?r(?:es)?|cup[oó]n(?:es)?|c[oó]digos?|no est[aá] agotad\p{L}*|en (?:la )?tiendas?|volvi[oó]|repusieron)(?!\p{L})/iu;

/** Una respuesta corta que afirma que la oferta se agotó. */
export function saysSoldOut(reply: string): boolean {
  const t = reply.trim();
  return t.length <= 120 && SOLD.test(t) && !DOUBT.test(t);
}

/** El propio mensaje empieza marcado como agotado ("❌ AGOTADO", "[Agotada] ..."). */
export function soldOutHeader(text: string): boolean {
  return /^[^\p{L}\p{N}]*(?:oferta\s+)?(?:agotad[oa]s?|sin stock)(?![\p{L}\p{N}]| en | la talla)/iu.test(text.trim());
}
