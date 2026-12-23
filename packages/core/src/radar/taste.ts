import { foldText } from "../search";
import { dealCard } from "./card";
import { dealCategories, type DealCategory } from "./categories";
import { CHAT_STOP } from "./hot";

/*
 * Gustos y repetidos: que no llegue el mismo producto una y otra vez, y que lo que se avisa se parezca a lo que
 * la persona usa (lo que sigue, sus palabras y sus 👍 / 👎). Sin IA y sin guardar nada aparte de los votos.
 */

const STOP = new Set(
  "con sin por los las del una uno mas para solo hoy ahora aqui sku ref cod modelo color talla tallas unidad unidades original nuevo nueva dcto off real antes desde hasta error increible regalado regalada corran corre vuela ganga oferton preciazo imperdible historico minimo posicion pack marca envio gratis"
    .split(" "),
);

/** Palabras que identifican el producto de una oferta (sin links, precios, porcentajes ni palabras de venta). */
export function productWords(text: string): Set<string> {
  return new Set(
    foldText(text.replace(/https?:\/\/\S+/g, " "))
      .replace(/\$\s?[\d.,]+|\d+(?:[.,]\d+)?\s?%|\b\d{1,3}(?:\.\d{3})+\b/g, " ")
      .replace(/[^a-z0-9ñ]+/g, " ")
      .split(" ")
      .filter((w) => (/\d/.test(w) || w.length >= 3) && !STOP.has(w) && !CHAT_STOP.has(w))
      .map((w) => (w.length >= 5 && !/\d/.test(w) ? w.replace(/(es|s)$/, "") : w)),
  );
}

export interface DealId {
  words: Set<string>;
  urls: string[];
  price?: number;
}

export function dealId(p: { text: string; previewTitle?: string | null; storeLinks: { url: string }[]; links: string[]; prices: number[] }): DealId {
  const card = dealCard({ text: p.text, previewTitle: p.previewTitle, links: [...p.storeLinks.map((l) => l.url), ...p.links] });
  return {
    words: productWords(card.title || p.text.split("\n").slice(0, 3).join(" ")),
    urls: p.storeLinks.map((l) => l.url),
    price: card.now ?? (p.prices.length ? Math.min(...p.prices) : undefined),
  };
}

const similarity = (a: Set<string>, b: Set<string>) => {
  let common = 0;
  for (const w of a) if (b.has(w)) common++;
  return common / (a.size + b.size - common || 1);
};

/** ¿Es el mismo producto? Mismo link, o casi las mismas palabras y ningún número distinto ("S24" no es "S25"). */
export function sameDeal(a: DealId, b: DealId): boolean {
  if (a.urls.some((u) => b.urls.includes(u))) return true;
  if (Math.min(a.words.size, b.words.size) < 2) return false;
  const nums = (d: DealId) => [...d.words].filter((w) => /\d/.test(w));
  const [na, nb] = [nums(a), nums(b)];
  const [few, many] = na.length <= nb.length ? [na, nb] : [nb, na];
  if (few.some((n) => !many.includes(n))) return false;
  return similarity(a.words, b.words) >= 0.6;
}

/** ¿Ya se avisó? El mismo producto cuenta de nuevo solo si ahora está al menos 5 % más barato. */
export function isRepeatDeal(d: DealId, earlier: DealId[]): boolean {
  return earlier.some((e) => sameDeal(d, e) && !(d.price != null && e.price != null && d.price <= e.price * 0.95));
}

export interface TasteVote {
  text: string;
  vote: number;
}

export interface Taste {
  votes: { words: Set<string>; cats: DealCategory[]; vote: number }[];
  /** Categorías de lo que sigue, vigila o marcó con 👍. */
  affinity: Set<DealCategory>;
}

export function buildTaste(votes: TasteVote[], interests: string[]): Taste {
  const list = votes.filter((v) => v.vote !== 0).map((v) => ({ words: productWords(v.text), cats: dealCategories(v.text), vote: v.vote }));
  return { votes: list, affinity: new Set([...interests.flatMap((t) => dealCategories(t)), ...list.filter((v) => v.vote > 0).flatMap((v) => v.cats)]) };
}

/**
 * Cuánto sube o baja el puntaje de una oferta según los gustos (−8 a +3).
 * - Parecida a algo con 👎: −4. Parecida a algo con 👍: +2.
 * - Categoría con 2 o más 👎 que 👍: −3. Con 2 o más 👍 que 👎: +1.
 * - Nada que ver con lo que sigue o le gusta: −2 (`strict`: la persona no eligió categorías a mano).
 */
export function tasteScore(text: string, taste: Taste, strict = true): { score: number; reasons: string[] } {
  const words = productWords(text);
  const cats = dealCategories(text);
  let score = 0;
  const reasons: string[] = [];
  const near = taste.votes.map((v) => ({ v, s: similarity(words, v.words) })).filter((x) => x.s >= 0.4).sort((a, b) => b.s - a.s)[0];
  if (near) {
    score += near.v.vote > 0 ? 2 : -4;
    reasons.push(near.v.vote > 0 ? "parecido a algo que te gustó" : "parecido a algo que no te interesó");
  }
  const nets = cats.map((c) => taste.votes.filter((v) => v.cats.includes(c)).reduce((n, v) => n + v.vote, 0));
  if (nets.some((n) => n <= -2)) score -= 3;
  else if (nets.some((n) => n >= 2)) score += 1;
  if (strict && taste.affinity.size && !cats.some((c) => taste.affinity.has(c))) score -= 2;
  return { score, reasons };
}

/** Las primeras palabras del producto (suelen ser tipo y marca), para ofrecer "nada con X". */
export function muteWords(text: string, max = 2): string[] {
  return [...foldText(text.replace(/https?:\/\/\S+/g, " ")).replace(/[^a-z0-9ñ]+/g, " ").split(" ")]
    .filter((w, i, all) => w.length >= 4 && !/\d/.test(w) && !STOP.has(w) && !CHAT_STOP.has(w) && all.indexOf(w) === i)
    .slice(0, max);
}

export interface CategoryTaste {
  cat: DealCategory;
  up: number;
  down: number;
  /** Con 2 votos de diferencia ya cambia lo que se avisa (ver `tasteScore`); antes, todavía aprende. */
  state: "more" | "less" | "learning";
}

/** Qué se aprendió de los votos, por categoría: primero lo que ya cambia los avisos. */
export function tasteSummary(taste: Taste): CategoryTaste[] {
  const by = new Map<DealCategory, { up: number; down: number }>();
  for (const v of taste.votes)
    for (const c of v.cats) {
      const n = by.get(c) ?? { up: 0, down: 0 };
      if (v.vote > 0) n.up++;
      else n.down++;
      by.set(c, n);
    }
  return [...by]
    .map(([cat, n]): CategoryTaste => ({ cat, ...n, state: n.up - n.down >= 2 ? "more" : n.down - n.up >= 2 ? "less" : "learning" }))
    .sort((a, b) => Number(a.state === "learning") - Number(b.state === "learning") || b.up + b.down - (a.up + a.down));
}

/**
 * Qué ofertas conviene votar para aprender más con pocos votos: hasta 3 de cada categoría que aún no está clara
 * (con una sola no se alcanza la diferencia de 2), partiendo por las que más llegan, y sin productos parecidos.
 * Quedan intercaladas para que no salgan seguidas. Lo que no tiene categoría o ya está claro solo rellena.
 */
export function pickToTeach<T extends { text: string }>(items: T[], taste: Taste, opts: { count?: number; skipCats?: string[] } = {}): T[] {
  const count = opts.count ?? 20;
  const clear = new Set(tasteSummary(taste).filter((c) => c.state !== "learning").map((c) => c.cat));
  const groups = new Map<DealCategory, { item: T; words: Set<string> }[]>();
  const rest: { item: T; words: Set<string> }[] = [];
  for (const item of items) {
    const cats = dealCategories(item.text);
    if (cats.some((c) => opts.skipCats?.includes(c))) continue;
    const entry = { item, words: productWords(item.text) };
    const cat = cats.find((c) => !clear.has(c));
    if (cat) groups.set(cat, [...(groups.get(cat) ?? []), entry]);
    else rest.push(entry);
  }
  const picked: Set<string>[] = [];
  const take = (from: { item: T; words: Set<string> }[], max: number): T[] => {
    const out: T[] = [];
    for (const e of from) {
      if (out.length >= max) break;
      if (picked.some((w) => similarity(w, e.words) >= 0.5)) continue;
      picked.push(e.words);
      out.push(e.item);
    }
    return out;
  };
  let left = count;
  const columns: T[][] = [];
  for (const [, list] of [...groups].sort((a, b) => b[1].length - a[1].length)) {
    if (left <= 0) break;
    const some = take(list, Math.min(3, left));
    left -= some.length;
    columns.push(some);
  }
  const mixed = [0, 1, 2].flatMap((i) => columns.flatMap((c) => c.slice(i, i + 1)));
  return [...mixed, ...take(rest, left)];
}
