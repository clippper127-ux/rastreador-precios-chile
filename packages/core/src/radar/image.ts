import { formatCLP } from "../price";

/*
 * Ofertas publicadas como imagen (canales que solo ponen la foto y un link de afiliado: producto, precio y
 * descuento están en la imagen). La IA lee la imagen y el resultado se escribe como texto en el formato que el
 * resto del radar ya entiende ("$59.990 -> $29.990 (50%)"), así funcionan igual los filtros, la regla contra
 * precios inflados y las palabras clave.
 */

/** Marca con la que empieza lo leído de la imagen (se agrega al final del mensaje). */
export const IMAGE_TEXT_MARK = "📷 Leído de la imagen:";

export const IMAGE_PROMPT = `Eres un asistente que lee imágenes de ofertas de tiendas chilenas (precios en pesos chilenos, CLP).
Responde SOLO un JSON: {"oferta": true|false, "producto": "...", "marca": "...", "tienda": "...", "precio_ahora": 12990, "precio_antes": 19990, "descuento": 35, "cupon": "..."}.
- "oferta": true solo si la imagen muestra un producto con su precio (no memes, anuncios del canal, sorteos ni capturas de chat).
- "producto": nombre del producto como aparece (máx. 90 caracteres), sin precios.
- "precio_ahora": el precio que se paga hoy, número entero en pesos sin puntos. NUNCA el valor de una cuota ("12 cuotas de $2.990" no es el precio).
- "precio_antes": el precio normal o tachado, si aparece; si no, null. "descuento": el % si aparece; si no, null.
- "marca", "tienda", "cupon": solo si aparecen en la imagen; si no, null.
- No inventes nada que no se vea en la imagen.`;

export interface ImageDeal {
  product: string;
  brand?: string;
  store?: string;
  now?: number;
  before?: number;
  pct?: number;
  coupon?: string;
}

const int = (v: unknown): number | undefined => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.replace(/[^\d]/g, "")) : NaN;
  return Number.isFinite(n) && n >= 100 && n <= 50_000_000 ? Math.round(n) : undefined;
};
const str = (v: unknown, max: number): string | undefined => {
  const s = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  return s && s.toLowerCase() !== "null" ? s.slice(0, max) : undefined;
};

/** Valida la respuesta de la IA. null si no es una oferta o no trae producto y precio. */
export function parseImageDeal(json: unknown): ImageDeal | null {
  if (!json || typeof json !== "object") return null;
  const j = json as Record<string, unknown>;
  if (j.oferta !== true) return null;
  const product = str(j.producto, 90);
  // "$1" en una foto vale solo si también dice cuánto costaba antes.
  const now = int(j.precio_ahora) ?? (int(j.precio_antes) && typeof j.precio_ahora === "number" && j.precio_ahora >= 1 ? Math.round(j.precio_ahora) : undefined);
  if (!product || now == null) return null;
  let before = int(j.precio_antes);
  if (before != null && before <= now) before = undefined;
  const pctRaw = typeof j.descuento === "number" ? Math.round(j.descuento) : Number(String(j.descuento ?? "").replace(/[^\d]/g, "")) || undefined;
  // Con precio antes y ahora, el % sale de esos precios: la IA a veces lee otro % de la imagen
  // (caso real: "$15.990 → $14.990 (63%)"). El % de la IA solo se usa si no hay precio antes.
  const pct = before ? Math.min(99, Math.round((1 - now / before) * 100)) : pctRaw != null && pctRaw > 0 && pctRaw < 100 ? pctRaw : undefined;
  return { product, brand: str(j.marca, 40), store: str(j.tienda, 40), now, before, pct, coupon: str(j.cupon, 30) };
}

/** Texto para agregar al mensaje, en el formato que entiende el radar. */
export function imageDealText(d: ImageDeal): string {
  const lines = [IMAGE_TEXT_MARK, d.brand && !d.product.toLowerCase().includes(d.brand.toLowerCase()) ? `${d.brand} ${d.product}` : d.product];
  if (d.store) lines.push(`Tienda: ${d.store}`);
  lines.push(d.before ? `${formatCLP(d.before)} -> ${formatCLP(d.now!)}${d.pct ? ` (${d.pct}%)` : ""}` : `${formatCLP(d.now!)}${d.pct ? ` (${d.pct}% dcto)` : ""}`);
  if (d.coupon) lines.push(`Cupón: ${d.coupon}`);
  return lines.join("\n");
}
