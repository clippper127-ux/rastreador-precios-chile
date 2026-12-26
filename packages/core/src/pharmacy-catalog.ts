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

/** Fichas que parecen un remedio: nombran un principio activo, o traen una dosis con su formato. */
export function medicineEntries(p: CatalogPharmacy, xml: string): CatalogEntry[] {
  return sitemapLocs(xml).flatMap((url): CatalogEntry[] => {
    const path = pathOn(p, url);
    if (!path || !p.product.test(path)) return [];
    const title = titleFromProductUrl(url);
    if (/\b(?:jeringas?|agujas?|shampoo|acondicionador|guantes?|panal(?:es)?|perfume|labial|desodorante|gatos?|perros?)\b/.test(foldText(title))) return [];
    const med = readMedicine(title);
    const common = med.actives.length > 0;
    // Meki no pone el formato en la dirección ("losartan-potasico-100-mg-…"): ahí basta la dosis en mg, mcg o UI.
    const dosed = !!med.dose && (!!med.form || (p.id === "meki" && /mg|mcg|UI/.test(med.dose)));
    return common || dosed ? [{ url, title, common }] : [];
  });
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
