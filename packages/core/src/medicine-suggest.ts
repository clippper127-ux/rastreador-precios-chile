import { ACTIVES } from "./pharmacy";
import { foldText } from "./search";

/*
 * Sugerencias al escribir un remedio. La lista sale de los nombres del catálogo y se filtra en el navegador: lo que la
 * persona escribe no se envía a ninguna parte hasta que busca.
 */

export interface MedicineName {
  name: string;
  /** Dosis que existen, de la más común a la menos. */
  doses: string[];
}

const ACTIVE_RE = new RegExp(`^(?:${ACTIVES.map((a) => a.slice(0, -1)).join("|")})`);
/** Sales y palabras que no todas las farmacias escriben: con ellas la búsqueda encontraría menos. */
const NOISE =
  /^(?:potasic[oa]|sodic[oa]|calcic[oa]|magnesic[oa]|clorhidrato|hidrocloruro|maleato|besilato|succinato|fumarato|tartrato|acetato|sulfato|fosfato|trihidrato|monohidrato|cenabast|bioequivalente|generico|b|r|be|cd|x|de|y|con|laboratorio|comprimidos?|capsulas?|jarabe|crema|gel|gotas|suspension|solucion|oral|recubiertos?|\d+)$/;
const DOSE = /(\d+(?:[.,]\d+)?(?:\s*\/\s*\d+(?:[.,]\d+)?)?)\s*(mg|mcg|ui|%)(?![a-z])/i;

/** "Alexia Forte Fexofenadina 180 mg 30 Comprimidos" → Alexia Forte · 180 mg. */
export function splitMedicineName(title: string): { name: string; dose?: string } | undefined {
  const clean = title.replace(/\([^)]*\)/g, " ").replace(/[®™*"]/g, " ").replace(/\s+/g, " ").trim();
  const m = clean.match(DOSE);
  const head = (m ? clean.slice(0, m.index) : clean.split(/\s\d|,/)[0]!).split(/\s(?:para|sin)\s|\s(?:para|sin)$/i)[0]!.split(" ").filter(Boolean);
  const isActive = (w: string) => ACTIVE_RE.test(foldText(w));
  // Primero la marca: el principio activo que sigue no lo escriben todas las farmacias. Si parte por él, es genérico
  // ("Ácido Valproico" también).
  const firstActive = foldText(head[0] ?? "") === "acido" ? 0 : head.findIndex(isActive);
  const kept = (firstActive > 0 ? head.slice(0, firstActive) : head).filter((w) => !NOISE.test(foldText(w).replace(/[^a-z0-9]/g, "")) && /[a-z]/i.test(w)).slice(0, 4);
  const name = kept.map((w) => (w === w.toUpperCase() || w === w.toLowerCase() ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : w)).join(" ").replace(/[-,/.]+$/, "");
  if (foldText(name).replace(/[^a-z]/g, "").length < 3) return undefined;
  // "5 mg/ml" y "100 mg/5 ml" son concentraciones: basta el nombre.
  const perVolume = m && /^\s*\/\s*\d*\s*(?:ml|g|dosis)/i.test(clean.slice(m.index! + m[0].length));
  const dose = m && !perVolume ? `${m[1]!.replace(/\s/g, "").replace(/^(\d{1,3})[.,]000$/, "$1000").replace(".", ",")} ${m[2]!.toLowerCase() === "ui" ? "UI" : m[2]!.toLowerCase()}` : undefined;
  return { name, ...(dose && { dose }) };
}

/**
 * `exact`: el nombre viene de la ficha. Si viene de la dirección, su dosis no sirve: ahí "0,5 mg" se escribe "05-mg" o
 * "5-mg", y sugerir una dosis que no existe es peor que no sugerir ninguna.
 */
export function medicineNames(titles: { title: string; exact: boolean }[]): MedicineName[] {
  const all = new Map<string, { names: Map<string, number>; doses: Map<string, number>; n: number }>();
  const add = <K>(m: Map<K, number>, k: K) => m.set(k, (m.get(k) ?? 0) + 1);
  for (const { title, exact } of titles) {
    const s = splitMedicineName(title);
    if (!s) continue;
    const key = foldText(s.name);
    const e = all.get(key) ?? { names: new Map(), doses: new Map(), n: 0 };
    e.n++;
    // Con tilde es la forma bien escrita.
    e.names.set(s.name, (e.names.get(s.name) ?? 0) + (s.name === s.name.normalize("NFD").replace(/[̀-ͯ]/g, "") ? 1 : 100));
    if (s.dose && exact) add(e.doses, s.dose);
    all.set(key, e);
  }
  const top = <K>(m: Map<K, number>) => [...m].sort((a, b) => b[1] - a[1]).map(([k]) => k);
  return [...all.values()].sort((a, b) => b.n - a.n).map((e) => ({ name: top(e.names)[0]!, doses: top(e.doses).slice(0, 8) }));
}

/** Letras de diferencia (con dos cambiadas de lugar contando como una), hasta `max`. */
function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let [before, prev] = [[] as number[], Array.from({ length: b.length + 1 }, (_, i) => i)];
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j]!, before[j - 2]! + 1);
    }
    [before, prev] = [prev, row];
  }
  return prev[b.length]!;
}

export interface MedicineSuggestion {
  text: string;
  /** Se parece a lo escrito, pero no es igual ("omeprasol" → Omeprazol). */
  fixed: boolean;
}

/** `names` viene de lo más común a lo menos común, y ese orden se respeta. */
export function suggestMedicines(names: MedicineName[], typed: string, limit = 8): MedicineSuggestion[] {
  const q = foldText(typed).replace(/\s+/g, " ").trimStart();
  const at = q.search(/\s\d/);
  const word = (at < 0 ? q : q.slice(0, at)).trim();
  const dose = at < 0 ? "" : q.slice(at).replace(/\s/g, "").replace(".", ",");
  if (word.length < 2) return [];
  const starts: MedicineName[] = [];
  const inside: MedicineName[] = [];
  for (const n of names) {
    const f = foldText(n.name);
    if (f.startsWith(word)) starts.push(n);
    else if (word.length >= 3 && f.includes(` ${word}`)) inside.push(n);
  }
  // Escrito completo, va primero aunque haya otros más comunes que parten igual.
  starts.sort((a, b) => Number(foldText(b.name) === word) - Number(foldText(a.name) === word));
  let hits = [...starts, ...inside];
  const fixed = !hits.length && word.length >= 5;
  if (fixed) {
    const max = word.length >= 8 ? 2 : 1;
    hits = names
      .map((n) => {
        const f = foldText(n.name);
        // Mientras se escribe se compara con el comienzo; escrito completo, con el nombre entero.
        return { n, d: Math.min(distance(word, f, max), distance(word, f.slice(0, word.length), max)) };
      })
      .filter((x) => x.d <= max)
      .sort((a, b) => a.d - b.d)
      .map((x) => x.n);
  }
  const out: MedicineSuggestion[] = [];
  const push = (text: string) => {
    if (out.length < limit && !out.some((o) => o.text === text)) out.push({ text, fixed });
  };
  const doses = (n: MedicineName) => n.doses.filter((d) => foldText(d).replace(/\s/g, "").startsWith(dose));
  // Un solo remedio claro: se ofrecen sus dosis. Varios: uno de cada uno primero.
  for (const n of hits.slice(0, hits.length > 3 ? limit : 3)) {
    if (!dose) push(n.name);
    if (dose || hits.length <= 3 || n === hits[0]) for (const d of doses(n).slice(0, hits.length === 1 ? limit : 3)) push(`${n.name} ${d}`);
  }
  return out;
}
