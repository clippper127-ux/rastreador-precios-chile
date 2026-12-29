import { bestPriceNoCard, bestPriceWithCard } from "./price";
import type { CLP, SearchResult } from "./types";
import { isWear, otherColor, sameWear } from "./wear";

/*
 * Búsqueda unificada SIN IA: normalización de texto, relevancia y agrupación entre tiendas.
 * Orden de confianza para decir "es el mismo producto": EAN → marca + modelo + título parecido.
 * Una IA (opcional, Fase 5+) solo desempataría casos dudosos; la app funciona completa sin ella.
 */

const STOPWORDS = new Set(
  "de del la las el los y o con sin para por en un una unos unas al a mas más tipo nuevo nueva original oferta envio envío gratis pack x"
    .split(" "),
);

export function foldText(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

/** Tokens comparables: sin tildes, sin palabras vacías, plurales simples a singular, "wh-1000xm5" → "wh1000xm5". */
export function tokenize(s: string): string[] {
  const folded = foldText(s)
    // sinónimos de consolas: "PlayStation 5", "Play Station 5" → "ps5"
    .replace(/\bplay\s?station\s?(\d)\b/g, "ps$1")
    // "L'Oréal", "L´Occitane", "L Oreal" → "loreal", "loccitane".
    .replace(/(?<![a-z0-9])([ld])\s?['’‘´`]\s?(?=[a-z])/g, "$1")
    .replace(/(?<![a-z0-9])l oreal\b/g, "loreal")
    .replace(/\bt-?\s?shirts?\b/g, "polera")
    // "Galaxy S24+" es el Plus.
    .replace(/(\d)\+(?=\s|$)/g, "$1 plus")
    // une códigos de modelo con guion: "wh-ch720n" → "whch720n", "wf-c510" → "wfc510"
    .replace(/\b([a-z]{1,4})-([a-z]{0,4}\d\w*)\b/g, "$1$2")
    // y con espacio cuando sigue un número: "wh 1000xm5", "ps 5" (no "TV 2026", "LED 55" ni "HD 4K": año, tamaño y resolución)
    .replace(/\b(?!(?:tv|led|oled|qled|qned)\s)([a-z]{1,4})\s(?![48]k\b)(\d\w*)\b/g, "$1$2")
  ;
  return normalizeMeasures(folded)
    .split(/[^a-z0-9]+/)
    .map((t) => (t.length > 4 && t.endsWith("es") && !/\d/.test(t) ? t.slice(0, -2) : t.length > 3 && t.endsWith("s") && !/\d/.test(t) ? t.slice(0, -1) : t))
    .map((t) => SYNONYMS[t] ?? t)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

/*
 * Medidas: cada tienda las escribe distinto ("400 gr", "0,4 kg", "1TB", "1000 GB", "55''", "55 pulgadas", "pack 6").
 * Se llevan a una unidad base para que la versión se compare bien: g, ml, gb, pulg, un (y w, hz, mah, cm, mm, mb).
 */
const UNIT: [RegExp, string, number][] = [
  [/^(kilos?|kgs?)$/, "g", 1000],
  [/^(gramos?|grs?|g)$/, "g", 1],
  [/^(litros?|lts?|l)$/, "ml", 1000],
  [/^(ml|cc|mls)$/, "ml", 1],
  [/^tb$/, "gb", 1000],
  [/^gb$/, "gb", 1],
  [/^mb$/, "mb", 1],
  [/^(pulgadas?|pulg|''|"|”)$/, "pulg", 1],
  [/^(unidades?|unid|un|uds?)$/, "un", 1],
  [/^(mah|w|hz|cm|mm)$/, "", 1],
];

const MEASURE_RE =
  /(\d+(?:[.,]\d+)?)\s*(kilos?|kgs?|gramos?|grs?|g|litros?|lts?|l|mls|ml|cc|tb|gb|mb|pulgadas?|pulg|''|"|”|unidades?|unid|un|uds?|mah|w|hz|cm|mm)(?![a-z0-9])/g;

export function normalizeMeasures(folded: string): string {
  return folded
    // "Pack 6", "Pack de 6", "Pack X4".
    .replace(/(?<![a-z])pack\s?(?:de\s?|x\s?)?(\d+)(?![a-z0-9]|[.,]\d)/g, " $1un ")
    // "X2 Detergente Omo" (no "X7 Pro").
    .replace(/^\s*x([2-9])\s+(?=[a-z])(?!(?:pro|plus|ultra|lite|max)\b)/, " $1un ")
    .replace(/(?<![a-z0-9.,])(\d+)\s?pack(?![a-z])/g, " $1un ")
    .replace(MEASURE_RE, (all, num: string, unit: string) => {
      const rule = UNIT.find(([re]) => re.test(unit));
      if (!rule) return all;
      const n = Number(num.replace(",", ".")) * rule[2];
      if (!Number.isFinite(n)) return all;
      const value = Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10).replace(".", "_");
      return ` ${value}${rule[1] || unit} `;
    });
}

/** Tokens de medida normalizados ("200g", "1000gb", "55pulg", "6un"). */
export function isMeasureToken(t: string): boolean {
  return /^\d+(?:_\d+)?(g|ml|gb|mb|pulg|un|mah|w|hz|cm|mm)$/.test(t);
}

function fmtNum(n: number): string {
  return n.toLocaleString("es-CL", { maximumFractionDigits: 1 });
}

/** Etiqueta legible de una medida normalizada: "1000g" → "1 kg", "1500ml" → "1,5 L", "1000gb" → "1 TB", "55pulg" → '55"'. */
export function measureLabel(t: string): string {
  const m = t.match(/^(\d+)(?:_(\d+))?([a-z]+)$/);
  if (!m) return t;
  const n = Number(`${m[1]}${m[2] ? `.${m[2]}` : ""}`);
  switch (m[3]) {
    case "g":
      return n >= 1000 ? `${fmtNum(n / 1000)} kg` : `${fmtNum(n)} g`;
    case "ml":
      return n >= 1000 ? `${fmtNum(n / 1000)} L` : `${fmtNum(n)} ml`;
    case "gb":
      return n >= 1000 && n % 1000 === 0 ? `${fmtNum(n / 1000)} TB` : `${fmtNum(n)} GB`;
    case "pulg":
      return `${fmtNum(n)}"`;
    case "un":
      return `${fmtNum(n)} un.`;
    default:
      return `${fmtNum(n)} ${m[3] === "mah" ? "mAh" : m[3]}`;
  }
}

const IS_TV = /\b(tv|televisor|television|televisión)\b/i;
/** Código completo de una tele: tamaño + serie + sufijo del país ("UN55U8000HGXZS", "43LB6500PSB", "55U7ESG"). */
const TV_CODE = /(?<![a-z0-9])(?:un|qn)?(24|32|40|42|43|48|50|55|58|60|65|70|75|77|83|85|86|98)([a-z]{1,3}\d{1,4}[a-z]*?)(?:a?g?xzs|ps[a-d](?:\.[a-z]+)?|sg)?(?![a-z0-9])/gi;
/** Series que dice el código ("u8000h"), para encontrarlas al buscar. */
const tvSeries = (title: string) => (IS_TV.test(title) ? [...title.matchAll(TV_CODE)].map((m) => m[2]!.toLowerCase()) : []);

/**
 * Título de una tele para comparar: el código completo queda como tamaño y serie, y el tamaño suelto como pulgadas
 * (Hites escribe "55 Mini Led… Smart Tv").
 */
function tvTitle(title: string): string {
  if (!IS_TV.test(title)) return title;
  title = title.replace(TV_CODE, ' $1" $2 ');
  if (/\d+pulg/.test(normalizeMeasures(foldText(title)))) return title;
  return title.replace(/(?<![\w.,/-])(24|32|40|42|43|48|50|55|58|60|65|70|75|77|83|85|86|98)(?![\w.,%/-]|\s*(?:w|hz|cm|mm|un|a|-)\b)/i, '$1"');
}

/** Cosas donde los litros o kilos son su capacidad, no lo que traen: "Cafetera 1,1 L", "Lavadora 10 kg". */
const HOLDS =
  /\b(cafeteras?|hervidor(es)?|teteras?|freidoras?|air ?fryers?|microondas|hornos? electricos?|licuadoras?|batidoras?|(multi)?procesadora?s?|jugueras?|arroceras?|ollas?|sarten(es)?|termos?|jarr[oa]s?|hieleras?|coolers?|basureros?|refrigerador(es)?|frigobar(es)?|freezers?|congelador(es)?|lavadoras?|secadoras?|lavavajillas|aspiradoras?|hidrolavadoras?|deshumidificador(es)?|humidificador(es)?|dispensador(es)?|mochilas?|maletas?|balanzas?)\b/;
/** Lo que se gasta aunque nombre un aparato: "Detergente lavadora 3 L", "Lavavajillas líquido 750 ml". */
const CONSUMED = /\b(detergentes?|limpiador(es)?|descalcificador(es)?|desincrustantes?|suavizantes?|abrillantador(es)?|liquid[oa]|gel|crema|espuma|capsulas?|tabletas?|pastillas?|jabon|shampoo|alimento|recargas?|repuestos? de (jabon|alcohol))\b/;

/** ¿La medida del título es la capacidad de un aparato o recipiente? Lo que viene tras "para" no cuenta. */
export function isCapacity(title: string): boolean {
  const t = title.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
  return HOLDS.test(t.split(/\bpara\b/)[0]!) && !CONSUMED.test(t);
}

/** Lo que rinde no es lo que trae: "500 ml, rinde 3 litros" son 500 ml. */
const YIELD = /\b(?:rinden?|rendimiento|equivalen?|preparan?|hacen?)\s*:?\s*(?:(?:de|a|hasta|por)\s+)*\d+(?:[.,]\d+)?\s*(?:litros?|lts?|l|ml|cc|kilos?|kgs?|gramos?|grs?|g)(?![a-z0-9])/gi;
/** Se mezcla con agua antes de usar: no es lo mismo que el envase listo. */
const TO_DILUTE = /\b(?:diluir|diluibles?)\b/i;

/**
 * La "versión" de un producto según su título: tamaño, peso, capacidad, pulgadas, unidades.
 * Ignora "4G"/"5G" (redes de celulares, no gramos). Devuelve tokens normalizados en orden.
 */
export function variantOf(title: string): string[] {
  const out: string[] = [];
  for (const t of tokenize(tvTitle(title.replace(YIELD, " ")))) {
    if (!isMeasureToken(t) || /^[345]g$/.test(t) || out.includes(t)) continue;
    if (/(g|ml|gb|pulg|un)$/.test(t)) out.push(t);
  }
  return out;
}

/** Palabras que las tiendas escriben de varias formas (ya sin tildes y en singular). */
const SYNONYMS: Record<string, string> = {
  televisor: "tv",
  television: "tv",
  televisore: "tv",
  laptop: "notebook",
  console: "consola",
  headphone: "audifono",
  celular: "smartphone",
  telefono: "smartphone",
  plu: "plus",
  auricular: "audifono",
  auriculare: "audifono",
  camiseta: "polera",
  remera: "polera",
  tee: "polera",
  hoodie: "poleron",
  sudadera: "poleron",
  sneaker: "zapatilla",
  oversized: "oversize",
  // Colores: "polera negra" también es "Polera Mujer Negro".
  negra: "negro",
  blanca: "blanco",
  roja: "rojo",
  amarilla: "amarillo",
  morada: "morado",
  rosada: "rosado",
  dorada: "dorado",
  plateada: "plateado",
  // Género ("hombres" queda "hombr" al pasar a singular).
  hombr: "hombre",
  caballero: "hombre",
  varon: "hombre",
  dama: "mujer",
  nina: "nino",
  infantil: "nino",
  junior: "nino",
  kid: "nino",
  juvenil: "joven",
};

/** Para quién es: si lo buscas para hombre, no se muestra lo de mujer o niño (sí lo unisex o de adulto). */
const GENDERS = new Set(["hombre", "mujer", "nino"]);
const FOR_ADULTS = new Set(["unisex", "adulto"]);
/** Edades: no van en GENDERS porque al buscarlas sí se exigen en el título ("shampoo bebé" no es cualquier shampoo). */
const AGES = new Set(["joven", "bebe"]);
const isAudience = (w: string) => GENDERS.has(w) || AGES.has(w);

function genderOk({ gender: want, tokens }: ParsedQuery, words: string[]): boolean {
  if (!want) return true;
  const g = words.filter((w) => isAudience(w) || FOR_ADULTS.has(w));
  // Si el título no dice para quién es, no se descarta. Si también buscaste la edad ("bebé niña"), vale con ella.
  if (!g.length || g.includes(want) || g.some((w) => AGES.has(w) && tokens.includes(w))) return true;
  // Lo de joven son tallas de niño grande; lo de bebé es otra cosa.
  if (want === "nino") return g.includes("joven");
  return g.some((w) => FOR_ADULTS.has(w)) && !g.some((w) => AGES.has(w) || w === "nino");
}

/** ¿Los dos títulos dicen para quién son y no coinciden? "Mujer" y "Joven" no son la misma zapatilla. */
function otherAudience(a: Set<string>, b: Set<string>): boolean {
  if ([a, b].some((t) => t.has("unisex"))) return false;
  const of = (t: Set<string>) => [...t].filter(isAudience).map((w) => (w === "joven" ? "nino" : w));
  const [x, y] = [of(a), of(b)];
  return x.length > 0 && y.length > 0 && !x.some((w) => y.includes(w));
}

/** Tokens con dígitos: modelos, capacidades y tallas (lo que distingue productos parecidos). */
export function modelTokens(tokens: string[]): string[] {
  return tokens.filter((t) => /\d/.test(t));
}

export interface ParsedQuery {
  raw: string;
  tokens: string[];
  models: string[];
  /** "hombre", "mujer" o "nino" si la búsqueda lo dice (no se exige como palabra del título). */
  gender?: string;
  /** Números sueltos de una cifra ("air force 1", "2 plazas"): también tienen que estar en el título. */
  digits: string[];
}

export function parseQuery(q: string): ParsedQuery {
  const raw = q.trim().replace(/\s+/g, " ").slice(0, 120);
  const all = tokenize(raw);
  const gender = all.find((t) => GENDERS.has(t));
  const rest = all.filter((t) => !GENDERS.has(t));
  // Si solo escribiste "hombre", se busca la palabra tal cual.
  const tokens = rest.length ? rest : all;
  // Lo que ya quedó dentro de un modelo o medida ("ps 5" → ps5, "1 litro" → 1000ml) no se pide de nuevo.
  const digits = [...normalizeMeasures(foldText(raw).replace(/\bplay\s?station\s?\d\b/g, " ").replace(/\b[a-z]{1,4}\s\d\w*\b/g, " ")).matchAll(/(?<![\w.,-])\d(?![\w.,-])/g)].map((m) => m[0]);
  return { raw, tokens, digits, models: modelTokens(tokens), ...(gender && rest.length && { gender }) };
}

/** 0..1: cuánto del texto buscado aparece en el título. Los modelos (con números) son obligatorios. */
export function relevance(query: ParsedQuery, title: string): number {
  if (!query.tokens.length) return 0;
  const words = tokenize(title);
  if (!genderOk(query, words)) return 0;
  const t = new Set(words);
  const joined = [...t].join(" ");
  if (query.models.some((m) => !t.has(m) && (isMeasureToken(m) || !joined.includes(m)))) return 0;
  const hits = query.tokens.filter((q) => t.has(q) || [...t].some((x) => x.startsWith(q) || q.startsWith(x))).length;
  return hits / query.tokens.length;
}

/**
 * Palabras que indican un accesorio, juego o repuesto "para" el producto buscado.
 * Si aparecen ANTES de lo buscado ("Bolso para PS5", "Base cargadora consola PS5") y no las escribiste, no es lo que buscas.
 */
const ACCESSORY = new Set(
  // Solo cosas que casi siempre son "para" otro producto (no "juego", "base" ni "kit": "Juego de sábanas", "Base cama").
  ("bolso funda estuche case carcasa cover skin vinilo sticker protector mica lamina videojuego control joystick mando " +
    "almohadilla cable cargador cargadora soporte adaptador repuesto correa giftcard membresia suscripcion")
    .split(" "),
);

/** Versión de un modelo: "iPhone 15" no es el "15 Pro", ni "Galaxy S24" el "S24 Ultra". */
const EDITIONS = new Set("pro max plus mini ultra lite fe se neo".split(" "));
/** Qué es el producto. Las tiendas de marca a veces lo omiten ("Froens Oversize Negra"): se acepta si no dice que es OTRA cosa. */
const KINDS = new Set("polera poleron polar camisa blusa vestido falda jean pantalon short buzo jogger chaqueta parka gorro jockey calcetin zapatilla zapato bota botin sandalia mochila audifono parlante smartphone notebook tablet tv".split(" "));
/** Palabras que casi nunca vienen en el título y no cambian el producto. */
const OPTIONAL = new Set(["smart", "barato", "barata", "precio"]);
const NOT_CONSOLE = new Set("dualsense pulse portal juego control audifono volante camara headset".split(" "));
const CONSOLES = /^(ps\d|xbox|switch|nintendo)$/;

/** Misma palabra, con distinto género ("negro"/"negra", "inalambrico"/"inalambrica") o abreviada con punto ("inal."). */
function sameWord(q: string, x: string): boolean {
  if (q === x) return true;
  // "airpods pro" también es "AirPods Pro 3" (se lee "pro3").
  if (q.length >= 2 && q.length <= 4 && x.startsWith(q) && /^\d+[a-z]{0,2}$/.test(x.slice(q.length))) return true;
  if (q.length < 5 || Math.abs(q.length - x.length) > 1) return false;
  const stem = (w: string) => w.replace(/[aeo]$/, "");
  return stem(q) === stem(x);
}

/** Mismo modelo: "whch720n" ≈ "whch720nb" (letra de color al final), pero "s24" ≠ "s24fe", "15" ≠ "150" y "128gb" ≠ "1128gb". */
function sameModel(m: string, x: string, tokens: string[]): boolean {
  if (m === x) return true;
  if (isMeasureToken(m)) return false;
  // "iPhone15" pegado, o la medida sin unidad ("tv 55", "iphone 15 128").
  if (/^\d+$/.test(m)) return x === `${m}pulg` || x === `${m}gb` || tokens.some((t) => t !== m && `${t}${m}` === x);
  if (x.startsWith(m)) {
    const tail = x.slice(m.length);
    return /^[a-z]+$/.test(tail) && !EDITIONS.has(tail) && (m.length >= 5 || tail.length <= 2);
  }
  return m.length >= 6 && /[a-z]$/.test(m) && m.slice(0, -1) === x;
}

/** ¿Está esta palabra de la búsqueda entre las del título? */
function hasWord(query: ParsedQuery, q: string, words: string[]): number {
  // Dos palabras seguidas que la tienda escribe juntas: "tecni art" → "Tecniart".
  const i = query.tokens.indexOf(q);
  const joined = [`${query.tokens[i - 1] ?? ""}${q}`, `${q}${query.tokens[i + 1] ?? ""}`].filter((w) => w !== q && w.length >= 6 && !/\d/.test(w));
  const at = joined.length ? words.findIndex((x) => joined.includes(x)) : -1;
  if (at >= 0) return at;
  // La misma cera para el pelo se vende como "pasta". Solo si la búsqueda trae más datos ("cera" sola no es pasta de dientes).
  if (q === "cera" && query.tokens.length >= 3 && !words.includes("cera") && words.includes("pasta")) return words.indexOf("pasta");
  return words.findIndex((x) => (/\d/.test(q) ? sameModel(q, x, query.tokens) : sameWord(q, x) || query.models.some((m) => /^\d+$/.test(m) && `${q}${m}` === x)));
}

/** Palabras de la búsqueda que no aparecen en ningún resultado (para explicar una búsqueda vacía). */
export function missingWords(query: ParsedQuery, results: Pick<SearchResult, "title" | "brand">[]): string[] {
  const titles = results.map((r) => tokenize(`${r.title} ${r.brand ?? ""}`));
  const written = query.raw.split(" ");
  return query.tokens
    .filter((q) => !OPTIONAL.has(q) && !titles.some((w) => hasWord(query, q, w) >= 0))
    // Tal como la escribiste ("froens"), no en singular.
    .map((q) => written.find((w) => tokenize(w).includes(q)) ?? q);
}

/**
 * Sin coincidencias exactas: qué búsqueda sí las tendría al quitar una sola palabra ("cera loreal art deco" → "cera
 * loreal art"). Nunca quita el modelo ni una medida, y deja al menos dos palabras.
 */
export function withoutOneWord(query: ParsedQuery, results: SearchResult[]): { query: string; dropped: string; count: number }[] {
  const written = query.raw.split(" ");
  return written
    .flatMap((dropped, i) => {
      if (/\d/.test(dropped) || !tokenize(dropped).length) return [];
      const rest = parseQuery(written.filter((_, k) => k !== i).join(" "));
      if (rest.tokens.length < 2 || rest.tokens.length >= query.tokens.length) return [];
      const count = groupResults(results, rest).length;
      return count ? [{ query: rest.raw, dropped, count }] : [];
    })
    .sort((a, b) => b.count - a.count)
    .slice(0, 2);
}

export const isRefurbished = (title: string) => /reacondicionad|refurbished|open box|\busad[oa]\b|seminuev/i.test(title);

/**
 * ¿El título corresponde exactamente a lo buscado?
 * - Tienen que estar TODAS las palabras y el modelo exacto (sin "Pro", "Plus"... que no escribiste).
 * - Se descartan accesorios y juegos ("Bolso para PS5") salvo que los hayas buscado.
 */
export function matchesQuery(query: ParsedQuery, title: string, brand?: string, keywords: string[] = []): boolean {
  if (!query.tokens.length) return false;
  // La marca va al final: así "Funda Sony…" sigue teniendo el accesorio antes de lo buscado.
  const words = [...tokenize(`${title} ${brand ?? ""}`), ...tvSeries(title)];
  if (!genderOk(query, [...words, ...tokenize(keywords.join(" "))])) return false;
  const positions = query.tokens.map((q) => hasWord(query, q, words));
  const missing = query.tokens.filter((q, i) => positions[i]! < 0 && !OPTIONAL.has(q));
  const kindOmitted = missing.length === 1 && KINDS.has(missing[0]!) && query.tokens.length >= 3 && !words.some((w) => KINDS.has(w));
  if (missing.length && !kindOmitted) return false;
  if (positions.every((p) => p < 0)) return false;
  const folded = foldText(title);
  if (query.digits.some((d) => !new RegExp(`(?<![\\d.,])${d}(?![\\d]|[.,]\\d)`).test(folded))) return false;
  const hasModel = query.digits.length > 0 || query.models.some((m) => !isMeasureToken(m));
  // "pro 2" se lee "pro2": se compara sin el número.
  const base = (w: string) => w.replace(/\d.*$/, "");
  // "Mini LED" y "Ultra HD" son la pantalla, no una edición como "iPhone 13 mini".
  const editionWords = tokenize(`${folded.replace(/\bmini[ -]?(?=q?n?led\b)|\bultra[ -]?(?=hd\b|high\b)/g, " ")} ${brand ?? ""}`);
  if (hasModel && editionWords.some((w) => EDITIONS.has(base(w)) && !query.tokens.some((t) => base(t) === base(w)))) return false;
  // Buscar solo "ps5" es buscar la consola, no los juegos ("God of War PS5").
  if (query.tokens.every((q) => CONSOLES.test(q)) && !words.includes("consola") && (!CONSOLES.test(words[0]!) || words.some((w) => NOT_CONSOLE.has(w)))) return false;

  const first = Math.min(...positions.filter((p) => p >= 0));
  const wanted = new Set(query.tokens);
  const accessoryBefore = words.slice(0, first).some((w) => ACCESSORY.has(w) && !wanted.has(w));
  // "... para PS5", "compatible con PS5": accesorio aunque la palabra no esté en la lista.
  const raw = foldText(title);
  const forOther = /\b(para|compatible( con)?|compatibles)\b/.test(raw) && !/\b(para|compatible)\b/.test(foldText(query.raw))
    ? (() => {
        const idx = raw.search(/\b(para|compatible)\b/);
        const before = tokenize(raw.slice(0, idx));
        // Accesorio si antes de "para" no aparece nada de lo buscado.
        return !query.tokens.some((q) => before.some((x) => x === q || x.startsWith(q)));
      })()
    : false;
  return !accessoryBefore && !forOther;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  const union = a.size + b.size - inter;
  return union ? inter / union : 0;
}

/**
 * Códigos de modelo del fabricante en el link o el SKU ("vn000d7qba2" en vans.cl, zapatos.cl y Belsport).
 * Letras y números juntos, 8 a 16 caracteres (no ids solo numéricos ni hashes largos).
 */
export function styleCodes(r: Pick<SearchResult, "url" | "sku">): string[] {
  let path = "";
  try {
    path = decodeURIComponent(new URL(r.url).pathname);
  } catch {
    /* link inválido */
  }
  return [...new Set(`${path} ${r.sku ?? ""}`.toLowerCase().split(/[^a-z0-9]+/))].filter(
    (t) => t.length >= 8 && t.length <= 16 && /[a-z]/.test(t) && /\d/.test(t) && !/^[a-f0-9]{12,}$/.test(t),
  );
}

/** Mismo código, o uno es el otro + talla al final ("vn000d7qba2420" = "vn000d7qba2" + talla 42). */
function sameStyle(a: string[], b: string[]): boolean {
  return a.some((x) =>
    b.some((y) => {
      if (x === y) return true;
      const [s, l] = x.length < y.length ? [x, y] : [y, x];
      return l.startsWith(s) && l.length - s.length <= 4 && /^\d+$/.test(l.slice(s.length));
    }),
  );
}

/** ¿Son el mismo producto? EAN manda; si no, código de modelo; si no, marca compatible + modelos iguales + títulos parecidos. */
export function sameProduct(a: SearchResult, b: SearchResult): boolean {
  if (a.ean && b.ean) return a.ean === b.ean;
  if (a.solotodoProductId && b.solotodoProductId) return a.solotodoProductId === b.solotodoProductId;
  const brandA = a.brand ? foldText(a.brand) : undefined;
  const brandB = b.brand ? foldText(b.brand) : undefined;
  if (brandA && brandB && brandA !== brandB && !brandA.includes(brandB) && !brandB.includes(brandA)) return false;
  if (sameStyle(styleCodes(a), styleCodes(b))) return true;

  const ta = new Set(tokenize(`${a.brand ?? ""} ${tvTitle(a.title)}`));
  const tb = new Set(tokenize(`${b.brand ?? ""} ${tvTitle(b.title)}`));
  if (otherAudience(ta, tb)) return false;
  if (isWear(a.title) || isWear(b.title)) return sameWear(a, b);
  const ma = modelTokens([...ta]);
  const mb = modelTokens([...tb]);
  // Una tele Mini LED, OLED o QLED no es la LED común, salvo que compartan el código del modelo ("m70h").
  if (panel(a.title) !== panel(b.title) && ![...ta].some((t) => tb.has(t) && t.length >= 4 && /[a-z]/.test(t) && /\d/.test(t) && !isMeasureToken(t))) return false;
  const sim = jaccard(ta, tb);
  if (ma.length && mb.length) {
    // Todos los modelos del título más corto deben estar en el otro (evita juntar 128 GB con 256 GB).
    // Tolera una letra final de diferencia ("whch720" ≈ "whch720n"), pero nunca en números ("128gb" ≠ "256gb").
    const [short, long] = ma.length <= mb.length ? [ma, mb] : [mb, ma];
    const close = (x: string, y: string) =>
      x === y || (/[a-z]$/.test(x.length > y.length ? x : y) && Math.abs(x.length - y.length) === 1 && (x.startsWith(y) || y.startsWith(x)));
    if (!short.every((m) => long.some((l) => close(m, l)))) return false;
    // Código de modelo fuerte (letras + números, 5+ caracteres, p. ej. "whch720n"): casi único → basta un título algo parecido.
    // Modelos débiles ("15", "128gb") se repiten entre productos → exigir títulos más parecidos.
    const strong = short.some((m) => m.length >= 5 && /[a-z]/.test(m) && /\d/.test(m));
    return sim >= (strong ? 0.1 : 0.35);
  }
  return sim >= 0.6;
}

const panel = (title: string) => foldText(title).match(/\bmini[ -]?q?n?led\b|\b(?:oled|qled|qned)\b/)?.[0].replace(/[ -]/g, "") ?? "";

export interface ResultGroup {
  key: string;
  title: string;
  brand?: string;
  imageUrl?: string;
  items: (SearchResult & { bestNoCard?: CLP; bestWithCard?: CLP })[];
  bestNoCard?: CLP;
  bestWithCard?: CLP;
  relevance: number;
  /** Versión según el título: medidas normalizadas ("200g", "1000gb", "55pulg"). Ver measureLabel. */
  variant: string[];
}

/**
 * Agrupa resultados de varias tiendas. Un grupo no repite tienda (variantes de color de la misma tienda
 * quedan como grupos aparte). Orden: relevancia y luego precio.
 */
/**
 * Mercado Libre y otros marketplaces repiten el mismo producto con títulos que solo cambian en color o talla
 * ("…Para Hombre, Color Ne", "…Para Hombre, Talla Bl"). Dentro de una misma tienda, si el título es casi igual
 * y el precio parecido, queda la más barata con `similar` = cuántas se juntaron.
 * No se juntan si cada una trae un código de modelo distinto (colores de Vans con el mismo título).
 */
const MARKETPLACES = new Set(["mercadolibre"]);

export function collapseSimilar(results: SearchResult[]): SearchResult[] {
  const price = (r: SearchResult) => bestPriceNoCard(r) ?? bestPriceWithCard(r) ?? Infinity;
  // Solo marketplaces (o vendedores terceros): en tiendas con catálogo propio cada ficha es una variante real.
  const repeats = (r: SearchResult) => MARKETPLACES.has(r.storeId) || r.sellerType === "third_party";
  const genderOf = (t: Set<string>) => [...t].filter(isAudience).sort().join(",");
  const kept: { r: SearchResult; tokens: Set<string>; codes: string[]; at: number }[] = [];
  const indexed = results.map((r, at) => ({ r, at })).sort((a, b) => price(a.r) - price(b.r));
  for (const { r, at } of indexed) {
    const tokens = new Set(tokenize(r.title));
    const codes = styleCodes(r);
    const twin = !repeats(r) ? undefined : kept.find(
      (k) =>
        k.r.storeId === r.storeId &&
        repeats(k.r) &&
        genderOf(k.tokens) === genderOf(tokens) &&
        !(k.r.ean && r.ean && k.r.ean !== r.ean) &&
        !(k.codes.length && codes.length && !sameStyle(k.codes, codes)) &&
        jaccard(k.tokens, tokens) >= 0.6 &&
        price(r) <= price(k.r) * 1.25 &&
        !variantConflict(k.r.title, r.title),
    );
    if (twin) {
      const other = { url: r.url, title: r.title, price: Number.isFinite(price(r)) ? price(r) : undefined, seller: r.seller };
      twin.r = { ...twin.r, similar: (twin.r.similar ?? 0) + 1 + (r.similar ?? 0), others: [...(twin.r.others ?? []), other, ...(r.others ?? [])] };
    }
    else kept.push({ r, tokens, codes, at });
  }
  // Se mantiene el orden original (manda la tienda directa sobre SoloTodo, etc.).
  return kept.sort((a, b) => a.at - b.at).map((k) => k.r);
}

/**
 * Una tienda no dice el tamaño ("Coca-Cola Zero", $4.390) y otra sí ("Coca-Cola Zero 1,5 L", $2.290): con precios así de
 * distintos es probable que sea otro envase. Mejor aparte que un "desde" engañoso.
 */
function maybeOtherSize(a: SearchResult, b: SearchResult): boolean {
  if (a.ean && a.ean === b.ean) return false;
  const sized = (r: SearchResult) => variantOf(r.title).some((t) => /^\d+(?:_\d+)?(g|ml)$/.test(t));
  if (sized(a) === sized(b) || isCapacity(a.title) || isCapacity(b.title)) return false;
  const [x, y] = [bestPriceNoCard(a), bestPriceNoCard(b)];
  return !!x && !!y && Math.max(x, y) > Math.min(x, y) * 1.4;
}

const BIG_STORES = /^(paris|falabella|ripley|lider|hites|la polar|abc|easy|sodimac|jumbo|tottus|mercado|aliexpress|amazon|temu)/i;

export function groupResults(input: SearchResult[], query?: ParsedQuery, opts: { loose?: boolean } = {}): ResultGroup[] {
  const groups: ResultGroup[] = [];
  const results = collapseSimilar(input);
  // Búsqueda por código de barras: la tienda ya filtró por EAN; se descartan solo los que traen OTRO EAN.
  const ean = query ? eanFromQuery(query) : undefined;
  for (const r of results) {
    // En la tienda propia de una marca el título no la repite ("Polera Oversize" en Froens).
    const brand = r.brand ?? (r.storeId.startsWith("google:") && !BIG_STORES.test(r.storeId.slice(7)) ? r.storeId.slice(7) : undefined);
    const text = `${brand ?? ""} ${r.title} ${(r.keywords ?? []).join(" ")}`;
    const rel = ean ? (r.ean && r.ean !== ean ? 0 : 1) : query ? relevance(query, text) : 1;
    if (query && rel < 0.5) continue;
    // Por defecto, solo coincidencias exactas (sin accesorios ni juegos); `loose` muestra también las parecidas.
    if (query && !ean && !opts.loose && !matchesQuery(query, r.title, brand, r.keywords)) continue;
    const item = { ...r, bestNoCard: bestPriceNoCard(r), bestWithCard: bestPriceWithCard(r) };
    const g = groups.find(
      (g) =>
        !g.items.some((i) => i.storeId === r.storeId) &&
        g.items.some((i) => sameProduct(i, r)) &&
        // Nunca juntar versiones distintas aunque se encadenen por otra tienda (825 GB ≠ 1 TB).
        !g.items.some((i) => variantConflict(i.title, r.title) || maybeOtherSize(i, r)) &&
        // Ni la zapatilla negra con la blanca a través de una tienda que no dice el color.
        !(isWear(r.title) && g.items.some((i) => !sameProduct(i, r) && otherColor(i.title, r.title))),
    );
    if (g) {
      g.items.push(item);
      g.relevance = Math.max(g.relevance, rel);
    } else {
      groups.push({ key: r.ean ?? `${r.storeId}:${r.url}`, title: r.title, brand: r.brand, imageUrl: r.imageUrl, items: [item], relevance: rel, variant: [] });
    }
  }
  for (const g of groups) {
    g.items.sort((a, b) => (a.bestNoCard ?? Infinity) - (b.bestNoCard ?? Infinity));
    const inStock = g.items.filter((i) => i.stockStatus !== "out_of_stock" && i.stockStatus !== "discontinued");
    g.bestNoCard = Math.min(...inStock.map((i) => i.bestNoCard ?? Infinity));
    g.bestWithCard = Math.min(...inStock.map((i) => i.bestWithCard ?? Infinity));
    if (!Number.isFinite(g.bestNoCard)) g.bestNoCard = undefined;
    if (!Number.isFinite(g.bestWithCard)) g.bestWithCard = undefined;
    g.imageUrl ??= g.items.find((i) => i.imageUrl)?.imageUrl;
    // El título más descriptivo del grupo.
    g.title = g.items.map((i) => i.title).sort((a, b) => b.length - a.length)[0] ?? g.title;
    g.variant = variantOf(g.title);
  }
  return groups.sort((a, b) => b.relevance - a.relevance || b.items.length - a.items.length || (a.bestNoCard ?? Infinity) - (b.bestNoCard ?? Infinity));
}

/**
 * Orden para comparar: primero lo que está en varias tiendas; después, una de cada tienda por turno (de la más
 * relevante y barata a la menos), para que una tienda con muchos resultados no tape a las demás.
 */
export function mixStores(groups: ResultGroup[]): ResultGroup[] {
  const multi = groups.filter((g) => g.items.length > 1).sort((a, b) => b.relevance - a.relevance || b.items.length - a.items.length);
  const queues = new Map<string, ResultGroup[]>();
  for (const g of groups) if (g.items.length === 1) queues.set(g.items[0]!.storeId, [...(queues.get(g.items[0]!.storeId) ?? []), g]);
  const out = [...multi];
  for (let i = 0; out.length < groups.length; i++) {
    const round = [...queues.values()].map((q) => q[i]).filter((g): g is ResultGroup => !!g);
    out.push(...round.sort((a, b) => b.relevance - a.relevance || (a.bestNoCard ?? Infinity) - (b.bestNoCard ?? Infinity)));
  }
  // Lo reacondicionado o usado va al final: casi siempre es lo más barato y taparía lo nuevo.
  return [...out.filter((g) => !isRefurbished(g.title)), ...out.filter((g) => isRefurbished(g.title))];
}

/** En cuántos productos aparece cada tienda, de más a menos. */
export function storeCounts(groups: ResultGroup[]): { storeId: string; count: number }[] {
  const n = new Map<string, number>();
  for (const g of groups) for (const i of g.items) n.set(i.storeId, (n.get(i.storeId) ?? 0) + 1);
  return [...n].map(([storeId, count]) => ({ storeId, count })).sort((a, b) => b.count - a.count);
}

/**
 * Consulta escrita en la página de búsqueda de una tienda (para emparejar capturas de la extensión).
 * Falabella ?Ntt=, Paris ?q=, Ripley /search/<q>, Lider ?q= o ?query=, Hites/SFCC ?q=.
 */
export function queryFromSearchUrl(url: string): string | undefined {
  try {
    const u = new URL(url);
    const fromParam = u.searchParams.get("Ntt") ?? u.searchParams.get("q") ?? u.searchParams.get("query") ?? u.searchParams.get("ft");
    if (fromParam) return fromParam.trim() || undefined;
    const m = u.pathname.match(/\/(?:search|busqueda|buscar)\/([^/?#]+)/i);
    return m ? decodeURIComponent(m[1]!).replace(/[+_-]+/g, " ").trim() || undefined : undefined;
  } catch {
    return undefined;
  }
}

/** ¿Es un código de barras EAN-8/UPC-A/EAN-13/GTIN-14 válido (dígito verificador incluido)? */
export function isValidEan(code: string): boolean {
  if (!/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(code)) return false;
  const digits = code.split("").map(Number);
  const check = digits.pop()!;
  const sum = digits.reverse().reduce((acc, d, i) => acc + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

/** Si la consulta es solo un código de barras, lo devuelve. */
/** ¿Los títulos declaran medidas distintas del mismo tipo? ("825 GB" vs "1 TB", "200 g" vs "350 g"). */
export function variantConflict(a: string, b: string): boolean {
  // "Kit shampoo + cera" no es la cera sola.
  // ("+ Control por Voz" es una función de la tele, no otro producto).
  const bundle = (s: string) => /\b(kit|combo)\b|\s\+\s(?!control (?:por|de) voz)/i.test(s);
  // Las consolas casi siempre vienen con juegos y cada tienda lo escribe a su manera: esas no se separan por esto.
  if (bundle(a) !== bundle(b) && !/consola|playstation|\bps\d|xbox|nintendo|switch/i.test(`${a} ${b}`)) return true;
  const va = variantOf(a);
  const vb = variantOf(b);
  const unit = (t: string) => t.replace(/^[\d_]+/, "");
  for (const u of new Set(va.map(unit))) {
    const xa = va.filter((t) => unit(t) === u);
    const xb = vb.filter((t) => unit(t) === u);
    if (xb.length && !xa.some((t) => xb.includes(t))) return true;
  }
  // "Para diluir, rinde 3 L" (sin decir cuánto trae) contra el de 3 L listo: solo son el mismo si comparten el contenido.
  const content = (v: string[]) => v.filter((t) => /^(g|ml)$/.test(unit(t)));
  if (TO_DILUTE.test(a) !== TO_DILUTE.test(b) && !content(va).some((t) => vb.includes(t))) return true;
  // "Pack de 2" contra un título sin cantidad (uno solo). Con más de 12 suele ser el contenido, y algunas tiendas lo omiten.
  const pack = (v: string[]) => v.map((t) => Number(t.match(/^(\d+)un$/)?.[1])).find((n) => n >= 2 && n <= 12);
  const units = (v: string[]) => v.some((t) => unit(t) === "un");
  if ((pack(va) && !units(vb)) || (pack(vb) && !units(va))) return true;
  return false;
}

/**
 * Versiones distintas entre los resultados (para "Elige la versión"), solo si la consulta no trae ya una medida.
 * Devuelve [{ token, label, count }] ordenado de menor a mayor dentro de cada unidad.
 */
export function variantChoices(groups: ResultGroup[], query: ParsedQuery): { token: string; label: string; count: number }[] {
  if (query.tokens.some(isMeasureToken)) return [];
  const counts = new Map<string, number>();
  for (const g of groups) for (const t of g.variant) counts.set(t, (counts.get(t) ?? 0) + 1);
  if (counts.size < 2) return [];
  const unit = (t: string) => t.replace(/^[\d_]+/, "");
  const num = (t: string) => Number(t.match(/^\d+/)?.[0] ?? 0);
  return [...counts]
    .map(([token, count]) => ({ token, label: measureLabel(token), count }))
    .sort((a, b) => unit(a.token).localeCompare(unit(b.token)) || num(a.token) - num(b.token))
    .slice(0, 12);
}

export function eanFromQuery(q: ParsedQuery): string | undefined {
  const raw = q.raw.replace(/\s+/g, "");
  return isValidEan(raw) ? raw : undefined;
}
