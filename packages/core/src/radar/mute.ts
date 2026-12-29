import { foldText } from "../search";
import { DEAL_CATEGORIES, DEAL_CATEGORY_IDS, dealCategories, type DealCategory } from "./categories";

/*
 * Qué ofrecer bloquear después de un 👎: para quién es ("niña"), qué es ("sandalias") y su categoría ("Calzado").
 * Nunca las primeras palabras del título: suelen ser la marca o la tienda y no le sirven a nadie.
 */

export interface MuteOption {
  label: string;
  /** Palabras a bloquear, o la categoría completa. */
  words?: string[];
  cat?: DealCategory;
}

const KIDS: MuteOption = { label: "Nada infantil (niños, niñas y bebés)", words: ["niño", "niña", "infantil", "kids", "bebé", "bebés"] };

const AUDIENCES: { re: RegExp; label: string; words: string[]; kids?: boolean }[] = [
  { re: /\b(?:nina|ninas|girls?)\b/, label: "Nada de niña", words: ["niña"], kids: true },
  { re: /\b(?:nino|ninos|boys?)\b/, label: "Nada de niño", words: ["niño"], kids: true },
  { re: /\b(?:bebes?|recien nacid[oa]s?|baby)\b/, label: "Nada de bebé", words: ["bebé", "bebés"], kids: true },
  // Sin botón propio: basta con "Nada infantil (niños, niñas y bebés)".
  { re: /\b(?:infantil(?:es)?|kids?|juniors?)\b/, label: "", words: [], kids: true },
  { re: /\b(?:juvenil(?:es)?|joven(?:es)?)\b/, label: "Nada juvenil", words: ["juvenil", "juveniles", "joven"] },
  { re: /\bescolar(?:es)?\b/, label: "Nada escolar", words: ["escolar"] },
];
const WOMEN = /\b(?:mujer|mujeres|dama|damas|femenin[oa]s?)\b/;
const MEN = /\b(?:hombre|hombres|varon|varones|masculin[oa]s?)\b/;

/** Marcas y palabras sueltas que están en las categorías pero no dicen qué es el producto. */
const NOT_TYPE = new Set(
  ("iphone galaxy xiaomi motorola huawei honor oppo realme pixel razr lenovo asus acer hp dell soundcore gopro gamer hdmi eucerin isdin cerave nivea loreal maybelline revlon nars masglo " +
    "mattel cofar mentos suntour sunrace pedigree whiskas kia hyundai chevrolet toyota nissan suzuki mazda peugeot citroen chery renault subaru mitsubishi volkswagen gac jac changan geely " +
    "editorial isbn panini anaya salamandra buscalibre zigzag sds glicemia camping yoga bebe holiday switch traje").split(" "),
);
const NOT_TYPE_PHRASES = new Set(["la roche", "l oreal", "estee lauder", "oral fresh", "secador multistyler", "stumble guys", "holiday time", "dog chow", "cat chow", "royal canin", "great wall", "zig zag", "penguin random house", "planeta lector", "tapa dura", "tapa blanda"]);

/** Productos que las categorías no nombran. */
const MORE_TYPES: Partial<Record<DealCategory, string[]>> = {
  tecnologia: ["mousepad", "mouse pad", "tripode", "microfono", "soporte", "funda", "carcasa", "bateria", "pila", "pilas", "adaptador", "proyector", "webcam", "lamina", "rele", "drone", "amplificador", "cartucho", "estuche"],
  hogar: ["espatula", "funda sofa", "caja", "arbusto", "planta artificial", "cuadro", "repisa", "florero", "vaso", "taza", "termo", "plancha de cocina", "griferia", "servilleta", "servilletas", "foco"],
  herramientas: ["tee ppr", "ppr", "candado", "broca", "brocas", "identificador", "enchufe", "manguera", "adhesivo", "lija"],
  autos: ["correa distribucion", "correa de distribucion", "manilla", "bomba de agua", "bomba de combustible", "tapa de distribuidor", "repuesto"],
  calzado: ["hawaianas", "ballerinas", "mocasin", "mocasines", "zueco", "zuecos", "crocs"],
  belleza: ["rubor", "balsamo", "base de maquillaje", "rimel"],
  ropa: ["polar", "leggings", "corbata"],
  juguetes: ["figura", "disfraz", "pistola de agua"],
};

/** Sirven para cualquier rubro ("soporte" de rodilla o de notebook): su categoría se decide por el resto del título. */
const ANY_CATEGORY = new Set(["soporte", "funda", "caja", "adaptador", "estuche", "bateria", "foco", "manilla", "repuesto", "lamina", "camara", "figura"]);
/** Siglas que nadie usa para pedir algo. */
const SAY: Record<string, string[]> = { edp: ["perfume", "edp"], edt: ["perfume", "edt"], ppr: ["ppr"], xmas: ["navidad", "xmas"] };

const singular = (s: string) =>
  foldText(s)
    .replace(/[^a-z0-9ñ]+/g, " ")
    .trim()
    .split(/\s+/)
    .map((w) => (w.length >= 5 && !/\d/.test(w) ? w.replace(/s$/, "").replace(/e$/, "") : w))
    .join(" ");

const TYPES = DEAL_CATEGORY_IDS.flatMap((cat) =>
  [...DEAL_CATEGORIES[cat].words, ...(MORE_TYPES[cat] ?? [])]
    .filter((w) => !NOT_TYPE.has(foldText(w)) && !NOT_TYPE_PHRASES.has(w))
    .map((word) => ({ cat, word, key: ` ${singular(word)} ` })),
);

/** Qué producto es, según el título: lo primero que nombra, antes de "para…" o "con…" (eso es de otro producto). */
export function productType(title: string): { word: string; cat?: DealCategory } | undefined {
  const t = ` ${singular(title)} `.replace(/(?<=\S.*) (?:para|con|sin|compatibl|inspirado|incluye|p) .*$/, " ");
  let best: { at: number; type: (typeof TYPES)[number] } | undefined;
  for (const type of TYPES) {
    const at = t.indexOf(type.key);
    if (at < 0) continue;
    if (!best || at < best.at || (at === best.at && type.key.length > best.type.key.length)) best = { at, type };
  }
  if (!best) return undefined;
  // Tal como está escrito en el aviso, con sus tildes.
  const key = best.type.key.trim();
  const raw = title.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const n = key.split(" ").length;
  const word = raw.map((_, i) => raw.slice(i, i + n).join(" ")).find((w) => singular(w) === key);
  return { word: word?.toLowerCase() ?? best.type.word, ...(!ANY_CATEGORY.has(best.type.word) && { cat: best.type.cat }) };
}

/** Lo que se ofrece bloquear, de lo más específico a lo más general. Vacío si el título no da para nada útil. */
export function muteOptions(title: string): MuteOption[] {
  const t = foldText(title);
  const out: MuteOption[] = [];
  const who = AUDIENCES.filter((a) => a.re.test(t));
  for (const a of who.filter((x) => x.words.length).slice(0, 2)) out.push({ label: a.label, words: a.words });
  if (who.some((a) => a.kids)) out.push(KIDS);
  // "Hombre mujer" o unisex no es de uno solo.
  else if (!who.length && !/\bunisex\b/.test(t) && WOMEN.test(t) !== MEN.test(t)) out.push(WOMEN.test(t) ? { label: "Nada de mujer", words: ["mujer", "dama"] } : { label: "Nada de hombre", words: ["hombre", "varón"] });
  const type = productType(title);
  const words = type && (SAY[type.word] ?? [type.word]);
  if (words) out.push({ label: `Nada de ${words[0]}`, words });
  const cat = type?.cat ?? dealCategories(title)[0];
  if (cat) out.push({ label: `Nada de la categoría ${DEAL_CATEGORIES[cat].label}`, cat });
  return out;
}
