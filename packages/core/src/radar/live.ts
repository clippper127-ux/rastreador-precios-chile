import { foldText } from "../search";

/*
 * ¿La oferta que se mandó sigue viva? Reglas puras (sin red): cuándo un resultado del buscador de una tienda es EL
 * MISMO producto del aviso, y qué decir según el precio de ahora.
 */

/** in: sigue a ese precio (o menos) · up: hay stock pero subió · out: se agotó. */
export type LiveState = "in" | "up" | "out";

/** Palabras que ponen o quitan las tiendas sin cambiar el producto. */
const FILLER = new Set(
  "de del la el los las con para y en por a al un una generico generica genericos genericas nuevo nueva original oficial marca color talla unidad unidades abc falabella sodimac tottus hites paris ripley lider easy".split(" "),
);

const wordsOf = (s: string) => new Set(foldText(s).replace(/[™®©]/g, " ").split(/[^a-z0-9]+/).filter((w) => w && !FILLER.has(w)));
const numbersOf = (w: Set<string>) => [...w].filter((x) => /\d/.test(x)).sort().join(" ");

/**
 * ¿Es el mismo producto? Estricto a propósito: es peor decir "sigue viva" por otro producto que no decir nada.
 * - Mismos números exactos ("Tetera 5 L" no es "Tetera 3 Lts"; "Pack 36" no es "Pack 4").
 * - Casi todas las palabras del aviso están en el resultado, y el resultado no agrega muchas otras.
 */
export function sameProductName(advertised: string, found: string, brand?: string): boolean {
  const a = wordsOf(advertised);
  const f = wordsOf(`${found} ${brand ?? ""}`);
  if (a.size < 3) return false;
  if (numbersOf(a) !== numbersOf(f)) return false;
  const common = [...a].filter((w) => f.has(w)).length;
  return common / a.size >= 0.85 && common / f.size >= 0.7;
}

/** De los resultados de una tienda, el mismo producto; si lo venden varios, el de precio más parecido al del aviso. */
export function pickSameProduct<T extends { title: string; brand?: string }>(advertised: { title: string; price: number }, results: T[], priceOf: (r: T) => number | null | undefined): { hit: T; price: number } | undefined {
  return results
    .flatMap((r) => {
      const price = priceOf(r);
      // Un precio absurdo frente al del aviso es otro formato (unidad suelta, caja, repuesto).
      if (!price || price < advertised.price * 0.5 || price > advertised.price * 10) return [];
      return sameProductName(advertised.title, r.title, r.brand) ? [{ hit: r, price }] : [];
    })
    .sort((x, y) => Math.abs(x.price - advertised.price) - Math.abs(y.price - advertised.price))[0];
}

/** Hasta 2 % más caro cuenta como el mismo precio (redondeos, decimales). */
export function liveState(advertised: number | undefined, now: number | undefined): LiveState {
  return advertised != null && now != null && now > advertised * 1.02 ? "up" : "in";
}
