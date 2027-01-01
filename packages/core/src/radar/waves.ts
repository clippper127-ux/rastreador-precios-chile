import type { DealCategory } from "./categories";
import { isRepeatDeal, type DealId } from "./taste";

/*
 * Tandas: muchas ofertas buenas del mismo tipo en poco rato (136 perfumes en una madrugada). De a una, el tope diario
 * deja pasar unas pocas al azar; juntas caben todas las mejores en un solo mensaje.
 */

/** Minutos que abarca una tanda, cuántas ofertas distintas la forman, cuántas se muestran y cuánto ahorra cada una (pesos). */
export const WAVE_MINUTES = 60;
export const WAVE_MIN = 8;
export const WAVE_SHOWN = 10;
export const WAVE_SAVING = 15_000;

export interface WaveDeal {
  postId: number;
  deal: DealId;
  cats: DealCategory[];
  /** Ahorro comprobado contra su precio más bajo anterior. */
  saved: number;
}

export interface Wave {
  cat: DealCategory;
  /** Las mejores, de mayor a menor ahorro. */
  best: WaveDeal[];
  total: number;
}

/** Agrupa por categoría las ofertas de la última hora. `earlier`: lo ya avisado, que no se repite. */
export function findWaves(deals: WaveDeal[], earlier: DealId[] = [], min = WAVE_MIN): Wave[] {
  const byCat = new Map<DealCategory, WaveDeal[]>();
  for (const d of [...deals].sort((a, b) => b.saved - a.saved)) {
    const cat = d.cats[0];
    if (!cat) continue;
    const list = byCat.get(cat) ?? [];
    // El mismo producto en varios canales cuenta una vez.
    if (isRepeatDeal(d.deal, [...earlier, ...list.map((x) => x.deal)])) continue;
    byCat.set(cat, [...list, d]);
  }
  return [...byCat].filter(([, list]) => list.length >= min).map(([cat, list]) => ({ cat, best: list.slice(0, WAVE_SHOWN), total: list.length }));
}
