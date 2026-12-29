import { foldText, tokenize } from "./search";

/*
 * Ropa y calzado: casi todas las palabras del título se repiten entre productos distintos ("zapatillas running nike mujer
 * negras"), así que parecerse no basta. Lo que manda es el nombre del modelo ("downshifter 14") y el color principal.
 */

const set = (s: string) => new Set(s.split(" "));
const WEAR = set("polera poleron polar camisa blusa vestido falda jean pantalon short buzo jogger chaqueta parka gorro jockey calcetin calceta zapatilla zapato bota botin sandalia zueco chala");
/** No dicen cuál es: deporte, para quién, material corriente y palabras de relleno. */
const GENERIC = set(
  "urbana urbano running run training trekking deportiva deportivo escolar casual tenis tennis lifestyle moda outdoor " +
    "hombre mujer nino joven bebe unisex adulto dama men women male female wmn w m " +
    "cuero gamuza algodon tela color talla numero modelo oficial de del la el los las en y con sin para por un una",
);
const COLOR_OF: Record<string, string> = Object.fromEntries(
  ("negro:negro,black blanco:blanco,white rojo:rojo,red azul:azul,blue,navy,marino verde:verde,verd,green,oliva gris:gris,gri,grey,gray,grafito,plomo rosado:rosado,rosa,pink,fucsia " +
    "amarillo:amarillo,yellow morado:morado,violeta,lila,purple,purpura celeste:celeste,celest naranjo:naranjo,naranja,orange cafe:cafe,marron,brown beige:beige,beig,crema,hueso,cream,arena " +
    "dorado:dorado,gold plateado:plateado,silver turquesa:turquesa burdeo:burdeo,vino multicolor:multicolor")
    .split(" ")
    .flatMap((c) => c.split(":")[1]!.split(",").map((w) => [w, c.split(":")[0]!])),
);

interface Wear {
  kinds: string[];
  /** Palabras del nombre, ordenadas. */
  name: string;
  /** El primero que nombra: "Negras/Blancas" es negra. */
  color?: string;
}

function readWear(title: string, brands: Set<string>): Wear {
  const words = foldText(title)
    .replace(/\btallas?\s*:?\s*\d+(?:[.,]\d+)?/g, " ")
    .replace(/[.,]0\b/g, "")
    .split(/[^a-z0-9.]+/)
    .map((w) => w.replace(/^\.+|\.+$/g, ""))
    .filter(Boolean)
    // En singular y con los mismos sinónimos que el buscador; lo muy corto ("7", "c", "lt") se deja como está.
    .map((w) => (/^[a-z]{3,}$/.test(w) ? (tokenize(w)[0] ?? w) : w));
  const color = words.map((w) => COLOR_OF[w]).find(Boolean);
  const name = [...new Set(words.filter((w) => !WEAR.has(w) && !GENERIC.has(w) && !COLOR_OF[w] && !brands.has(w)))];
  return { kinds: words.filter((w) => WEAR.has(w)), name: name.sort().join(" "), color };
}

export const isWear = (title: string) => tokenize(title).some((w) => WEAR.has(w));

/** ¿Dicen colores distintos? */
export function otherColor(a: string, b: string): boolean {
  const none = new Set<string>();
  const [x, y] = [readWear(a, none).color, readWear(b, none).color];
  return !!x && !!y && x !== y;
}

/** ¿La misma prenda? Mismo nombre de modelo completo, y sin tipo ni color distintos. Sin nombre no se puede saber: no. */
export function sameWear(a: { title: string; brand?: string }, b: { title: string; brand?: string }): boolean {
  const brands = new Set(tokenize(`${a.brand ?? ""} ${b.brand ?? ""}`));
  const [x, y] = [readWear(a.title, brands), readWear(b.title, brands)];
  if (!x.name || x.name !== y.name) return false;
  if (x.kinds.length && y.kinds.length && !x.kinds.some((k) => y.kinds.includes(k))) return false;
  return !x.color || !y.color || x.color === y.color;
}
