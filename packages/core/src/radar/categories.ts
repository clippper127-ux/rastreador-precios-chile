import { foldText } from "../search";

/*
 * Categorías de ofertas por palabras del mensaje (sin IA). Sirven para filtrar los avisos que no pediste
 * explícitamente (ofertas destacadas y errores de precio): "solo estas" y "nunca estas".
 * Un mensaje puede caer en varias categorías; si no reconoce ninguna, queda "sin categoría".
 */

export const DEAL_CATEGORIES = {
  ropa_interior: {
    label: "Ropa interior",
    words: ["sosten", "sostenes", "brasier", "bralette", "calzon", "calzones", "calzoncillo", "calzoncillos", "boxer", "boxers", "panty", "pantys", "colaless", "lenceria", "bikini", "trikini", "body", "faja", "peto deportivo", "ropa interior"],
  },
  ropa: {
    label: "Ropa",
    words: ["polera", "poleras", "camisa", "camisas", "pantalon", "pantalones", "jeans", "jean", "chaqueta", "parka", "poleron", "polerones", "vestido", "falda", "short", "shorts", "traje", "blusa", "tejido", "sweater", "chaleco", "calcetines", "pijama", "buzo", "calza", "calzas", "abrigo", "cortaviento", "jardinera", "enterito"],
  },
  calzado: {
    label: "Calzado",
    words: ["zapatilla", "zapatillas", "zapato", "zapatos", "bototo", "botin", "botines", "bota", "botas", "sandalia", "sandalias", "chala", "chalas", "pantufla", "pantuflas"],
  },
  accesorios: {
    label: "Bolsos y accesorios",
    words: ["mochila", "cartera", "bolso", "billetera", "reloj", "lentes de sol", "gafas", "cinturon", "jockey", "gorro", "bufanda", "maleta", "joya", "aros", "collar", "pulsera", "banano"],
  },
  tecnologia: {
    label: "Tecnología",
    words: ["notebook", "laptop", "celular", "smartphone", "iphone", "galaxy", "xiaomi", "tablet", "ipad", "audifonos", "airpods", "monitor", "tv", "televisor", "smart tv", "consola", "ps5", "playstation", "xbox", "nintendo", "switch", "cable", "cargador", "mouse", "teclado", "ssd", "disco duro", "pendrive", "parlante", "smartwatch", "motorola", "huawei", "honor", "oppo", "realme", "pixel", "razr", "lenovo", "asus", "acer", "hp", "dell", "camara", "impresora", "router", "gamer", "memoria ram", "power bank", "audifono", "soundcore", "gopro", "ps4", "hdmi", "joystick", "base de carga"],
  },
  electrohogar: {
    label: "Electrohogar",
    words: ["refrigerador", "lavadora", "secadora", "microondas", "horno", "airfryer", "freidora", "aspiradora", "cafetera", "licuadora", "hervidor", "ventilador", "estufa", "calefactor", "aire acondicionado", "batidora", "plancha", "lavavajillas", "congelador", "robot aspiradora"],
  },
  hogar: {
    label: "Hogar y muebles",
    words: ["sabanas", "plumon", "almohada", "toalla", "toallas", "sillon", "sofa", "colchon", "mesa", "silla", "lampara", "cortina", "olla", "ollas", "sarten", "vajilla", "cuchillo", "organizador", "alfombra", "velador", "escritorio", "closet", "comoda", "cama", "cojin", "cojines", "cortinas", "mesas", "sillas", "ampolleta", "ampolletas", "aplique", "molde", "moldes", "tetera", "colador", "plato", "platos", "parrilla", "servilletero", "toallero", "caja organizadora", "incienso"],
  },
  belleza: {
    label: "Belleza y cuidado personal",
    words: ["bloqueador", "protector solar", "shampoo", "acondicionador", "crema", "maquillaje", "labial", "serum", "desodorante", "cepillo de dientes", "cepillo dental", "pasta dental", "afeitadora", "rasuradora", "secador de pelo", "plancha de pelo", "eucerin", "isdin", "la roche", "cerave", "nivea", "loreal", "l oreal", "maybelline", "revlon", "nars", "estee lauder", "lipstick", "masglo", "enjuague bucal", "oral fresh", "oralfresh", "secador multistyler"],
  },
  // Aparte de las cremas y el maquillaje: a muchos les interesa lo uno y no lo otro.
  perfumes: {
    label: "Perfumes",
    words: ["perfume", "perfumes", "parfum", "parfums", "eau de", "edp", "edt", "colonia", "colonias", "fragancia", "fragancias"],
  },
  salud: {
    label: "Farmacia y salud",
    words: ["comprimidos", "capsulas", "jarabe", "medicamento", "vitamina", "vitaminas", "suplemento", "proteina", "colageno", "paracetamol", "ibuprofeno", "mascarilla", "termometro", "aposito", "glicemia", "cofar", "jeringa"],
  },
  supermercado: {
    label: "Supermercado y bebidas",
    words: ["vino", "cerveza", "pisco", "whisky", "ron", "aceite", "arroz", "fideos", "cafe", "leche", "detergente", "papel higienico", "toalla de papel", "lavaloza", "suavizante", "chocolate", "galletas", "bebida", "jugo", "atun", "cloro", "vodka", "gin", "espumante", "agua mineral", "mentos", "caramelo", "caramelos"],
  },
  bebe: {
    label: "Bebé",
    words: ["panales", "pañales", "coche", "cuna", "mamadera", "chupete", "toallitas humedas", "silla de auto", "bebe"],
  },
  juguetes: {
    label: "Juguetes",
    words: ["lego", "juguete", "juguetes", "muneca", "muñeca", "hot wheels", "barbie", "peluche", "puzzle", "rompecabezas", "juego de mesa", "funko", "mattel", "stumble guys", "juego de cartas", "juego logica"],
  },
  navidad: {
    label: "Navidad y fiestas",
    words: ["navidad", "navideno", "navidena", "navidenos", "navidenas", "xmas", "guirnalda", "guirnaldas", "holiday time", "viejito pascuero", "arbol de pascua"],
  },
  deporte: {
    label: "Deporte y aire libre",
    words: ["bicicleta", "mancuerna", "mancuernas", "trotadora", "pelota", "carpa", "saco de dormir", "patineta", "scooter", "pesas", "yoga", "camping", "balon", "balones", "suntour", "sunrace", "pedales", "conos de entrenamiento", "munequera"],
  },
  herramientas: {
    label: "Herramientas y construcción",
    words: ["taladro", "atornillador", "herramienta", "herramientas", "sierra", "esmeril", "hidrolavadora", "escalera", "pintura", "llave", "set de puntas", "bisagra", "bisagras", "remache", "remaches", "perno", "pernos", "clavos", "tornillos", "cincel", "cerradura", "sds", "bornera", "tomacorriente", "tapacanto", "pala"],
  },
  mascotas: {
    label: "Mascotas",
    words: ["perro", "perros", "gato", "gatos", "mascota", "mascotas", "arena sanitaria", "pedigree", "whiskas", "dog chow", "cat chow", "royal canin", "gatito", "cachorro"],
  },
  autos: {
    label: "Autos y repuestos",
    // Sin "auto", "motor", "moto", "mg", "repuesto", "vehiculo" ni "filtro de aire" solos: chocan con "silla de auto",
    // "repuesto de licuadora", "vehículo de juguete", "filtro de aire de motosierra", "Moto G" o "500 mg" (avisos reales).
    words: [
      "automotriz", "camioneta", "parachoque", "parachoques", "bisel",
      "retrovisor", "filtro de combustible", "filtro de aceite", "filtro de cabina", "sensor oxigeno",
      "sensor de oxigeno", "pastillas de freno", "disco de freno", "amortiguador", "amortiguadores", "bujia", "bujias",
      "neumatico", "neumaticos", "llanta", "llantas", "radiador", "embrague", "alternador", "aceite de motor", "aceite motor",
      "kia", "hyundai", "chevrolet", "toyota", "nissan", "suzuki", "mazda", "peugeot", "citroen", "chery", "great wall",
      "renault", "subaru", "mitsubishi", "volkswagen", "gac", "jac", "changan", "geely",
    ],
  },
  libros: {
    label: "Libros y cómics",
    // Sin "manga" ni "comics": chocan con "polera manga corta" y "Funko Pop DC Comics".
    words: ["libro", "libros", "novela", "novela grafica", "historieta", "tapa dura", "tapa blanda", "isbn", "editorial", "zig zag", "zigzag", "panini", "anaya", "salamandra", "penguin random house", "planeta lector", "buscalibre"],
  },
} as const satisfies Record<string, { label: string; words: string[] }>;

export type DealCategory = keyof typeof DEAL_CATEGORIES;
export const DEAL_CATEGORY_IDS = Object.keys(DEAL_CATEGORIES) as DealCategory[];

const norm = (s: string) => ` ${foldText(s).replace(/[^a-z0-9ñ]+/g, " ").trim()} `;

const PERFUME_NOISE: DealCategory[] = ["ropa", "ropa_interior", "accesorios", "belleza"];
const SCENTED = / (crema|shampoo|acondicionador|desodorante|jabon|locion|detergente|suavizante|cloro|ambiental|ambientador|difusor|vela|velas|toallitas|lavaloza) /;

/** Un perfume también es "belleza" para quien eligió esa categoría o para una tienda del rubro (no al revés). */
export const inCategory = (cats: string[], c: string) => cats.includes(c) || (c === "belleza" && cats.includes("perfumes"));

/** Categorías que menciona un texto (por palabra completa, sin tildes). */
export function dealCategories(text: string): DealCategory[] {
  const t = norm(text);
  const found = DEAL_CATEGORY_IDS.filter((c) => DEAL_CATEGORIES[c].words.some((w) => t.includes(norm(w))));
  if (!found.includes("perfumes")) return found;
  const fine = / (edp|edt|eau de) /.test(t);
  const word = / (perfumes?|parfums?|colonias?|fragancias?) /.test(t.replace(/ (sin|con|de) (perfume|fragancia)(?= )/g, " "));
  // "Crema sin perfume", "detergente con fragancia": ahí el perfume es una cualidad, no el producto.
  if (!fine && (!word || SCENTED.test(t))) return found.filter((c) => c !== "perfumes");
  // Marcas y líneas que parecen otra cosa: "JEAN Paul Gaultier", "BODY mist".
  return found.filter((c) => !PERFUME_NOISE.includes(c));
}

/** Sin plural: "peluches" = "peluche", "camiones" = "camión". */
const singular = (s: string) =>
  ` ${norm(s)
    .trim()
    .split(/\s+/)
    .map((w) => (w.length >= 5 && !/\d/.test(w) ? w.replace(/s$/, "").replace(/e$/, "") : w))
    .join(" ")} `;

/** ¿El texto contiene alguna de estas palabras (palabra completa, sin tildes, en singular o plural)? */
export function containsAnyWord(text: string, words: string[]): string | undefined {
  if (!words.length) return undefined;
  const t = singular(text);
  return words.find((w) => singular(w).trim() && t.includes(singular(w)));
}

/** "peluches, mouse pad y fundas" → ["peluches", "mouse pad", "fundas"]. */
export function parseBlockWords(text: string): string[] {
  const out = text
    .split(/[,;\n]+|\s+(?:y|e|ni|o)\s+/i)
    .map((w) => w.replace(/["'«»“”¡!¿?.]+/g, " ").replace(/\s+/g, " ").trim().toLowerCase().replace(/^(?:(?:de|las?|los|el|una?s?|unos|con|palabras?|ofertas?|nada|mas|más|ver)\s+)+/, "").slice(0, 30).trim())
    // Muy corta bloquearía casi todo; un número largo podría ser una tarjeta.
    .filter((w) => /\p{L}{3}/u.test(w) && !/\d(?:[ -]?\d){5}/.test(w));
  return [...new Set(out)];
}

/** "no quiero ver peluches", "ya no me mandes mousepads": palabras a bloquear, o undefined si no es ese pedido. */
export function parseBlockRequest(text: string): string[] | undefined {
  const m = text.trim().match(/^(?:ya\s+)?(?:no\s+(?:quiero|me\s+(?:muestres|mandes|env[ií]es|avises|interesan?))|bloquea(?:r|me)?|oculta(?:r|me)?)\s+(?:m[aá]s\s+)?(?:(?:ver|recibir|ofertas?|avisos?|nada)\s+)*(?:(?:de|con|que\s+digan?)\s+)?(.{3,120})$/is);
  const words = m ? parseBlockWords(m[1]!) : [];
  // "no quiero más" o una frase larga no nombran un producto.
  return words.length && words.every((w) => w.split(" ").length <= 4) ? words : undefined;
}

/** La palabra bloqueada que trae, salvo que sea de una categoría que la persona pidió ver siempre. */
export function blockedWord(text: string, words: string[], always: string[] = []): string | undefined {
  const w = containsAnyWord(text, words);
  return w && always.length && dealCategories(text).some((c) => always.includes(c)) ? undefined : w;
}

/** "perfumes", "los libros" → su categoría (por nombre o por la palabra que la nombra). */
export function categoryNamed(word: string): DealCategory | undefined {
  const w = singular(word);
  return DEAL_CATEGORY_IDS.find((c) => singular(c.replace(/_/g, " ")) === w || singular(DEAL_CATEGORIES[c].label) === w);
}

/**
 * ¿Se filtra este mensaje? Primero "nunca" (categorías o palabras bloqueadas), después "solo estas"
 * (si la lista no está vacía, el mensaje debe caer en alguna).
 */
export function blockedByFilters(
  text: string,
  f: { include: string[]; exclude: string[]; blockWords: string[]; always?: string[] },
): { blocked: boolean; why?: string } {
  const cats = dealCategories(text);
  if (cats.some((c) => f.always?.includes(c) && !f.exclude.includes(c))) return { blocked: false };
  const ex = cats.find((c) => f.exclude.includes(c));
  if (ex) return { blocked: true, why: DEAL_CATEGORIES[ex].label };
  const w = containsAnyWord(text, f.blockWords);
  if (w) return { blocked: true, why: `"${w}"` };
  if (f.include.length && !f.include.some((c) => inCategory(cats, c))) return { blocked: true, why: "fuera de tus categorías" };
  return { blocked: false };
}
