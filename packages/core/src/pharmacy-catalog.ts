import { readMedicine, type MedicineOffer } from "./pharmacy";
import { toCLP } from "./price";
import { foldText } from "./search";

/*
 * Catálogo propio de farmacias que no tienen un buscador para programas, pero publican el mapa de sus productos
 * (sitemap) y dejan leer cada ficha. El trabajador (apps/worker/src/pharmacies-once.ts) recorre las fichas de remedios
 * de a poco y guarda el precio; buscar en la app usa solo lo guardado. Nunca se usa su buscador ni su API interna, y
 * si una farmacia pide captcha o bloquea, se detiene.
 */

export interface CatalogPharmacy {
  id: "cruzverde" | "salcobrand" | "meki";
  name: string;
  host: string;
  /** Mapas de productos, o un índice que los nombra. */
  sitemaps: string[];
  /** Qué direcciones de esos mapas son fichas de producto. */
  product: RegExp;
  /** fetch: basta pedir la página · html: con navegador, sin ejecutar nada · page: la ficha se arma en el navegador. */
  read: "fetch" | "html" | "page";
}

export const CATALOG_PHARMACIES: CatalogPharmacy[] = [
  { id: "cruzverde", name: "Cruz Verde", host: "www.cruzverde.cl", sitemaps: ["https://www.cruzverde.cl/sitemap_index.xml"], product: /^\/[^/]+\/\d+\.html$/, read: "page" },
  { id: "salcobrand", name: "Salcobrand", host: "salcobrand.cl", sitemaps: ["https://salcobrand.cl/sitemap.xml"], product: /^\/products\/[^/]+$/, read: "html" },
  { id: "meki", name: "Meki", host: "farmaciameki.cl", sitemaps: ["https://farmaciameki.cl/server-sitemap.xml"], product: /^\/producto\/[^/]+$/, read: "fetch" },
];

/** Accesos rápidos de la app. El trabajador los lee primero para que siempre tengan precios. */
export const QUICK_MEDICINES = ["Paracetamol 500 mg", "Ibuprofeno 400 mg", "Losartán 50 mg", "Omeprazol 20 mg", "Metformina 850 mg", "Atorvastatina 20 mg"];

export const sitemapLocs = (xml: string): string[] => [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => m[1]!.replace(/&amp;/g, "&"));

/** Solo https y del mismo sitio: un mapa no puede mandar al lector a otra parte. */
const pathOn = (p: CatalogPharmacy, url: string): string | undefined => {
  if (!URL.canParse(url)) return undefined;
  const u = new URL(url);
  return u.protocol === "https:" && u.hostname === p.host ? u.pathname : undefined;
};

/** De un índice: los mapas que pueden traer productos (los de imágenes, categorías y contenido no). */
export const productSitemaps = (p: CatalogPharmacy, xml: string): string[] =>
  sitemapLocs(xml).filter((u) => pathOn(p, u)?.endsWith(".xml") && !/image|category|content|folder/i.test(u));

/** "/simperten-d-losartan-50-mg-30-comprimidos/1417.html" → "simperten d losartan 50 mg 30 comprimidos". */
export function titleFromProductUrl(url: string): string {
  const parts = new URL(url).pathname.replace(/\/\d+\.html$/, "").split("/");
  return (parts.at(-1) ?? "").replace(/-/g, " ").trim();
}

export interface CatalogEntry {
  url: string;
  title: string;
  /** Nombra un principio activo común: se revisa antes que el resto. */
  common: boolean;
}

/*
 * La dirección suele perder la dosis o el "%" ("flumetol-nf-01-supension-oftalmica-5-ml"). También cuenta como remedio lo
 * que dice un formato de farmacia, un principio activo por su terminación ("naratriptan") o una marca ya conocida.
 */
const NOT_MEDICINE =
  /\b(?:caninos?|felinos?|mascotas?|cachorros?|vet|[a-z]+vet|antiparasitario|pipetas?|serum|facial|faciales|rostro|fps\w*|spf\w*|solar|solares|maquillaje|pestanas?|esmaltes?|perfumes?|labiales|desodorantes?|antitranspirantes?|cepillos?|dental|dentales|bucal|enjuague|jabon|colonia|toilette|parfum|edt|edp|locion|corporal|capilar|cabello|tintura|coloracion|afeitar|depilatori\w*|bebida|colageno|proteina|whey|preservativos?|condones?|toallas?|toallitas?|sonda|venda|apositos?|mascarilla|antiarrugas|exfoliante|limpiador\w*|tonico|humectante|hidratante|globulos|chocolate|alcohol|aceite|manos|chupete|mamadera)\b/;
const MEDICINE_FORM =
  /\b(?:oftalmic\w*|colirio|ofteno|otic\w*|otologic\w*|jarabe|comprimidos?|comp|capsulas?|caps|tabletas?|grageas?|ovulos?|supositorios?|inyectable|inhalador|inhalacion|nasal|unguento|pomada|suspension|supension|gotas|sublingual|vaginal|liofilizado)\b/;
const ACTIVE_ENDING =
  /\b[a-z]{3,}(?:olona|sonida|sartan|april|opril|olol|statina|prazol|conazol|nidazol|micina|floxacino?|ciclina|cilina|triptan|gliptina|gliflozina|dipino|tidina|terol|asteride?|prost|caina|profeno|xicam|coxib|zepam|zolam|oxetina|triptilina|azina|vir|dronato|parina|xaban|setron|tropio|lukast|tasol|metasona|zolamida|mab|grel|fibrato|gabalina|zodona|apina|idona)\b/;
/** Primera palabra del nombre, que en un remedio de marca es la marca. */
const firstWord = (title: string) => foldText(title).match(/^[a-z]{5,}/)?.[0];

/**
 * Fichas que parecen un remedio. `brands`: primeras palabras de los remedios que ya se conocen, de cualquier farmacia:
 * así lo que se aprende en una sirve para encontrarlo en las otras.
 */
export function medicineEntries(p: CatalogPharmacy, xml: string, brands: ReadonlySet<string> = new Set()): CatalogEntry[] {
  const all = sitemapLocs(xml).flatMap((url) => {
    const path = pathOn(p, url);
    return path && p.product.test(path) ? [{ url, title: titleFromProductUrl(url) }] : [];
  });
  const sure = new Map(all.map((e) => [e.url, surelyMedicine(p, e.url, e.title)]));
  // "crema" o "parche" también encabezan remedios: una palabra con muchos productos que no lo son no es una marca.
  const other = new Map<string, number>();
  for (const e of all) if (!sure.get(e.url)) other.set(firstWord(e.title) ?? "", (other.get(firstWord(e.title) ?? "") ?? 0) + 1);
  return all.flatMap((e) => {
    const found = sure.get(e.url);
    if (found) return [found];
    const word = firstWord(e.title);
    return word && brands.has(word) && other.get(word)! <= 6 && !excluded(e.title) ? [{ ...e, common: false }] : [];
  });
}

const excluded = (title: string) =>
  /\b(?:jeringas?|agujas?|shampoo|acondicionador|guantes?|panal(?:es)?|perfume|labial|desodorante|gatos?|perros?)\b/.test(foldText(title)) || NOT_MEDICINE.test(foldText(title));

function surelyMedicine(p: CatalogPharmacy, url: string, title: string): CatalogEntry | undefined {
    if (/\b(?:jeringas?|agujas?|shampoo|acondicionador|guantes?|panal(?:es)?|perfume|labial|desodorante|gatos?|perros?)\b/.test(foldText(title))) return undefined;
    const med = readMedicine(title);
    const common = med.actives.length > 0;
    // Meki no pone el formato en la dirección ("losartan-potasico-100-mg-…"): ahí basta la dosis en mg, mcg o UI.
    const dosed = !!med.dose && (!!med.form || (p.id === "meki" && /mg|mcg|UI/.test(med.dose)));
    const text = foldText(title);
    const looks = MEDICINE_FORM.test(text) || ACTIVE_ENDING.test(text) || /\b\d+ percent\b|\d ?mc?g\b/.test(text);
    return common || dosed || (looks && !NOT_MEDICINE.test(text)) ? { url, title, common } : undefined;
}

type Node = Record<string, unknown>;
const isNode = (x: unknown): x is Node => typeof x === "object" && x !== null && !Array.isArray(x);
const typeOf = (n: Node) => [n["@type"]].flat();
const str = (x: unknown) => (typeof x === "string" && x.trim() ? x.replace(/\s+/g, " ").trim().slice(0, 300) : undefined);

/** "27.351" (punto de miles), "26459.0" y 1674 → pesos. */
function clp(x: unknown): number | undefined {
  if (typeof x === "string" && !/^\d{1,3}(?:\.\d{3})+$/.test(x.trim())) return toCLP(Number(x));
  return toCLP(x);
}

export const ldScripts = (html: string): string[] => [...html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]!);

/**
 * Lee la ficha con los datos que la farmacia publica para los buscadores (schema.org). `prices`: los precios que se ven
 * junto al producto; el mayor es el de lista, y uno menor al publicado es solo para quien tiene club o convenio.
 */
export function readProductPage(p: CatalogPharmacy, url: string, scripts: string[], prices: number[] = []): MedicineOffer | undefined {
  const nodes = scripts.flatMap((s): Node[] => {
    try {
      const json: unknown = JSON.parse(s);
      return [json].flat().flatMap((x) => (isNode(x) ? [x, ...[x["@graph"]].flat().filter(isNode)] : []));
    } catch {
      return [];
    }
  });
  const product = nodes.find((n) => typeOf(n).includes("Product"));
  const name = str(product?.name);
  if (!product || !name) return undefined;
  const ref = [product.offers].flat().find(isNode);
  const offer = ref && ref.price == null && ref["@id"] ? nodes.find((n) => n !== product && n["@id"] === ref["@id"] && n.price != null) : ref;
  const price = clp(offer?.price);
  if (!price) return undefined;
  // Si ninguno es el publicado, son de otro producto. Los de otra cosa (cuota, unidad) quedan fuera por tamaño.
  const near = prices.includes(price) ? prices.filter((n) => n >= price * 0.4 && n <= price * 4) : [];
  const before = Math.max(price, ...near);
  const club = Math.min(price, ...near);
  const description = typeof product.description === "string" ? product.description : "";
  const meki = p.id === "meki" ? description.split("•").map((s) => s.trim()) : [];
  const brand = isNode(product.brand) ? str(product.brand.name) : str(product.brand);
  const image = [product.image].flat().find((i): i is string => typeof i === "string" && i.startsWith("https://"));
  return {
    storeId: p.id,
    url,
    // Meki separa el nombre ("Losartan 100 mg") de la presentación ("30 Comprimidos recubiertos • Losartan • …").
    title: [name, meki[0]].filter(Boolean).join(" ").slice(0, 300),
    brand,
    imageUrl: image,
    priceNormal: before,
    priceOffer: before > price ? price : undefined,
    priceCard: club < price ? club : undefined,
    stockStatus: /OutOfStock|SoldOut|Discontinued/.test(String(offer?.availability)) ? "out_of_stock" : "in_stock",
    active: str(product.activeIngredient) ?? str(description.match(/principio activo:\s*([^/]+)/i)?.[1]) ?? (meki.length >= 3 ? str(meki[1]) : undefined),
  };
}

/**
 * Meki publica para los buscadores el precio sin el convenio de laboratorio, pero ese convenio es para todos (se aceptan
 * sus condiciones al pagar): es el precio que se paga. Solo se usa si la ficha también lo muestra.
 */
export function withMekiDeal(html: string, offer: MedicineOffer): MedicineOffer {
  const off = Number(html.match(/\\?"benefitPrice\\?":\{[^{}]*?\\?"discount\\?":(\d+)/)?.[1]);
  const listed = offer.priceOffer ?? offer.priceNormal;
  if (!off || !listed || off >= listed) return offer;
  const price = listed - off;
  const shown = [...html.matchAll(/>\$\s?([\d.]+)</g)].some((m) => toCLP(m[1]) === price);
  return shown ? { ...offer, priceNormal: offer.priceNormal ?? listed, priceOffer: price, programs: ["laboratorio"] } : offer;
}

/** Convenios que marca la ficha de Salcobrand para ese producto. No publica el precio con Fonasa: se pide en el local. */
export function salcobrandPrograms(html: string): string[] {
  return [...(/class="product-fonasa"/.test(html) ? ["fonasa"] : []), ...(/misb-banner-pdp__logo|"misalcobrand"/.test(html) ? ["misalcobrand"] : [])];
}

/** Precios que muestra la ficha de Salcobrand ("Precio Farmacia" y "Precio Internet"), sin los de otros productos. */
export function salcobrandPrices(html: string): number[] {
  const box = html.match(/id="product-price"[\s\S]{0,2500}/)?.[0] ?? "";
  return [...box.matchAll(/class="display-price">\s*\$\s?([\d.]+)/g)].flatMap((m) => toCLP(m[1]) ?? []).slice(0, 3);
}
