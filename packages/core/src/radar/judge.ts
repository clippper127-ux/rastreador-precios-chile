import { foldText } from "../search";
import { dealCategories, type DealCategory } from "./categories";
import type { OwnHistory } from "./prices";
import { parseClp } from "./requests";

/* "¿Conviene?": junta el precio, las otras tiendas y el historial en una respuesta corta. Sin IA. */

export interface OtherOffer {
  store: string;
  price: number;
  url: string;
}

export interface Judgement {
  level: "si" | "espera" | "no" | "nose";
  headline: string;
  /** Precio que se juzgó. */
  price?: number;
  cheaper?: OtherOffer;
}

const clp = (n: number) => `$${n.toLocaleString("es-CL")}`;
const dm = (d: Date) => `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}`;

export function judge(o: { price?: number; others: OtherOffer[]; history?: Pick<OwnHistory, "min" | "minAt" | "days"> }): Judgement {
  const others = [...o.others].sort((a, b) => a.price - b.price);
  const price = o.price ?? others[0]?.price;
  if (!price) return { level: "nose", headline: "No encontré el precio de ese producto, así que no puedo decirte si conviene." };
  // Menos de la mitad del precio: casi siempre otro formato, una copia o un error. No se recomienda.
  const cheaper = others.find((x) => x.price < price * 0.97 && x.price >= price * 0.5);
  if (cheaper) return { level: "no", price, cheaper, headline: `Ahí no: en ${cheaper.store} está a ${clp(cheaper.price)} (${Math.round((1 - cheaper.price / price) * 100)}% menos).` };
  const h = o.history && o.history.min >= price * (o.history.days >= 4 ? 0.25 : 0.4) ? o.history : undefined;
  if (h && h.min < price * 0.95) return { level: "espera", price, headline: `Puedes esperar: estuvo a ${clp(h.min)} el ${dm(h.minAt)} (${Math.round((1 - h.min / price) * 100)}% menos).` };
  if (h) return { level: "si", price, headline: `Sí, es buen precio: ${price < h.min * 0.99 ? `lo mejor que se había visto era ${clp(h.min)}` : "igual a lo mejor que se ha visto"}.` };
  if (o.price && others.length) return { level: "si", price, headline: `Es el precio más bajo que encontré, comparado con ${others.length === 1 ? "otra tienda" : `otras ${others.length} tiendas`}.` };
  return { level: "nose", price, headline: "No tengo con qué compararlo todavía: no lo encontré en otras tiendas ni en tus canales." };
}

const ASK = /(?:me\s+)?\bconviene\b|\bvale la pena\b|\b(?:es|esta|est[aá])\s+(?:a\s+)?(?:un\s+)?buen(?:a)?\s+(?:precio|oferta)\b|\best[aá]\s+barat[oa]\b/i;

/** "¿conviene la freidora oster 5 l a 34.990?" → producto y precio. `undefined`: no es esa pregunta. */
export function parseJudge(text: string): { title: string; price?: number } | undefined {
  const t = text.replace(/https?:\/\/\S+/g, " ").replace(/\s+/g, " ").trim();
  if (t.length > 200 || !ASK.test(t)) return undefined;
  let rest = t.replace(ASK, " ").replace(/[¿?¡!]/g, " ");
  const m = rest.match(/(?:\b(?:a|por|en)\s+)?\$\s?(\d[\d.]*)\s*(k|mil|lucas?)?|\b(?:a|por)\s+(\d[\d.]*)\s*(k|mil|lucas?)?(?=\s|$)/i);
  const price = m ? parseClp(m[1] ?? m[3]!, m[2] ?? m[4]) : undefined;
  if (m && price) rest = rest.replace(m[0], " ");
  rest = rest.replace(/\s+/g, " ").trim().replace(/^(?:comprar|compro|el|la|los|las|un|una|este|esta|esto|a|de)\s+/i, "").replace(/^(?:comprar|el|la|los|las|un|una|este|esta)\s+/i, "").trim();
  return { title: rest.slice(0, 100), ...(price && { price }) };
}

export interface StoreCoupon {
  code: string;
  store: string;
  benefit: string | null;
  minPurchase: number | null;
}

const key = (s: string) => foldText(s).replace(/\.(cl|com)$/, "").replace(/[^a-z0-9]/g, "");

/** Lo que el propio código dice que cubre: "SUPLEMENTOS20" no es para una licuadora. */
const CODE_SAYS: [RegExp, DealCategory[]][] = [
  [/suplement|creatin|protein|vitamin|farmacia|salud/, ["salud"]],
  [/belleza|beauty|perfum|makeup|maquill|skincare/, ["belleza", "perfumes"]],
  [/zapat|calzado|sneaker/, ["calzado"]],
  [/(?<!co)moda|ropa|vestuario|jeans|polera/, ["ropa", "ropa_interior", "calzado", "accesorios"]],
  [/juguet|lego/, ["juguetes"]],
  [/mascota|perro|gato/, ["mascotas"]],
  [/^bebe|panal/, ["bebe"]],
  [/libro/, ["libros"]],
  [/vinos?(?![a-z])|cerveza|licor/, ["supermercado"]],
  [/deporte|sport(?!ing)|bici/, ["deporte", "calzado", "ropa"]],
  [/tecno|celular|notebook|gamer|^tv(?![a-z])/, ["tecnologia"]],
  [/electro/, ["electrohogar", "tecnologia"]],
  [/mueble|colchon|deco(?![a-z])/, ["hogar"]],
];
const codeCategories = (code: string) => CODE_SAYS.filter(([re]) => re.test(foldText(code))).flatMap(([, cats]) => cats);

/**
 * Cupón de esa tienda que podría servir para el producto. Se descarta si pide una compra mínima mayor, o si es de
 * otra categoría ("20% en calzado" para un televisor). Aun así tiene condiciones: se muestra como "puede servir".
 */
export function couponFor(product: { title: string; price?: number | null; store: string }, coupons: StoreCoupon[]): StoreCoupon | undefined {
  const cats = dealCategories(product.title);
  return coupons.find((c) => {
    // Sin saber qué da (o si es de otra tienda) no se sugiere.
    if (!c.benefit || !/\d/.test(c.benefit) || key(c.store) !== key(product.store)) return false;
    if (c.minPurchase && product.price && c.minPurchase > product.price) return false;
    const wants = [...dealCategories(c.benefit ?? ""), ...codeCategories(c.code)];
    return !wants.length || wants.some((x) => cats.includes(x));
  });
}
