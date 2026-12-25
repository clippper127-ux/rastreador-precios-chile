import { foldText } from "./search";
import { compareMedicines, type MedicineOffer } from "./pharmacy";

/*
 * Descuentos que se buscan junto con el remedio: la lista de precios Fonasa y la portada de Ahumada (que publica sus
 * descuentos del día como imagen), y lo comentado en Telegram.
 */

export const AHUMADA = "https://www.farmaciasahumada.cl";
export const FONASA_URL = `${AHUMADA}/fonasa.html`;

// ─── Precios Fonasa ──────────────────────────────────────────────────────────

/** [nombre, principio activo, laboratorio, precio Fonasa, SKU, precio antes (0 = no lo dice)] */
export type FonasaRow = [string, string, string, number, number, number];

/** La página trae la lista completa en su HTML ("cat:[[…]]"). Vacía si cambió de formato. */
export function parseFonasa(html: string): FonasaRow[] {
  const raw = html.match(/\bcat:(\[\[[\s\S]*?\]\])/)?.[1];
  if (!raw) return [];
  try {
    return (JSON.parse(raw) as unknown[][]).filter(
      (r): r is FonasaRow => Array.isArray(r) && typeof r[0] === "string" && typeof r[1] === "string" && Number(r[3]) >= 100 && Number.isInteger(r[4]) && Number.isFinite(r[5]),
    );
  } catch {
    return [];
  }
}

export interface FonasaPrice {
  title: string;
  price: number;
  before?: number;
  url: string;
}

/** Los que corresponden a lo buscado (mismo criterio y dosis que la comparación), del más barato al más caro. */
export function fonasaFor(rows: FonasaRow[], query: string): FonasaPrice[] {
  const before = new Map(rows.map((r) => [`${AHUMADA}/${r[4]}.html`, r[5]]));
  const offers: MedicineOffer[] = rows.map((r) => ({ title: r[0], url: `${AHUMADA}/${r[4]}.html`, active: r[1], brand: r[2], priceNormal: r[3] }) as MedicineOffer);
  const { groups, loose } = compareMedicines(query, [{ store: "Fonasa", offers }]);
  return [...groups.flatMap((g) => g.rows), ...loose]
    .sort((a, b) => a.price - b.price)
    .map((r) => {
      const was = before.get(r.offer.url) ?? 0;
      return { title: r.offer.title, price: r.price, url: r.offer.url, ...(was > r.price && { before: was }) };
    });
}

// ─── Banners de la portada ───────────────────────────────────────────────────

/** Imágenes de la portada que pueden anunciar descuentos: las del carrusel (en versión de celular) y las tiras. */
export function bannerImages(html: string, limit = 12): string[] {
  const all = [...html.matchAll(/["'(]([^"'()\s]+\/(?:banner-home\/[^"'()\s?]+|css\/[^"'()\s?/]*farmacias-ahumada|Catalogos\/fonasa[^"'()\s?/]*)\.?(?:jpe?g|png|webp)?)(?:\?[^"'()\s]*)?["')]/gi)].map((m) => m[1]!);
  const urls = [...new Set(all.map((u) => (u.startsWith("/") ? AHUMADA + u : u)))].filter((u) => u.startsWith(`${AHUMADA}/`) && /\.(?:jpe?g|png|webp)$/i.test(u));
  // Cada anuncio viene en dos tamaños: basta uno.
  const phone = urls.filter((u) => /mobile|homem\d*/i.test(u.split("/").at(-1)!));
  const strips = urls.filter((u) => !u.includes("/banner-home/"));
  const slides = phone.length ? phone : urls.filter((u) => u.includes("/banner-home/"));
  // Se leen pocas por minuto: primero las que nombran un medio de pago o remedios, y las tiras (descuentos fijos).
  const first = (u: string) => (/rutpay|banco|cmr|falabella|fonasa|ripley|itau|medicament|remedio|tarjeta/i.test(u.split("/").at(-1)!) ? 0 : strips.includes(u) ? 1 : 2);
  return [...slides, ...strips].sort((a, b) => first(a) - first(b)).slice(0, limit);
}

export const bannerPrompt = (today: string) => `Eres un asistente que lee banners de una farmacia chilena. Hoy es ${today}.
Responde SOLO un JSON: {"descuentos": [{"con": "...", "porcentaje": 40, "dias": ["viernes"], "desde": "2026-12-24", "hasta": "2026-12-25", "sobre": "...", "medicamentos": true, "donde": "..."}]}.
- Un elemento por cada descuento que se vea. Si el banner no anuncia descuentos, responde {"descuentos": []}.
- "con": con qué se obtiene (banco, tarjeta, app, Fonasa, club). null si es para todos.
- "porcentaje": el número que aparece; null si no aparece.
- "dias": días de la semana en que vale siempre ("todos los viernes"); [] si no lo dice.
- "desde" y "hasta": solo si el banner nombra fechas ("jueves 24 y viernes 25"), como aaaa-mm-dd y cercanas a hoy; si no, null.
- "sobre": a qué categorías o marcas aplica, como aparece. "medicamentos": true solo si nombra medicamentos o remedios.
- "donde": dónde vale, si lo dice ("Exclusivo farmacias"); si no, null.
- No inventes nada que no se vea en la imagen.`;

export interface BannerDeal {
  who?: string;
  percent?: number;
  /** 0 = domingo … 6 = sábado. */
  days: number[];
  from?: string;
  until?: string;
  on: string;
  where?: string;
}

const DAY = ["domingo", "lunes", "martes", "miercoles", "jueves", "viernes", "sabado"];
const text = (v: unknown, max: number) => {
  const s = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  return s && s.toLowerCase() !== "null" ? s.slice(0, max) : undefined;
};
/** Una fecha a más de dos meses de hoy es un error de lectura. */
const near = (v: unknown, today: string) => {
  const s = typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v) ? v : undefined;
  return s && Math.abs(Date.parse(s) - Date.parse(today)) <= 62 * 86_400_000 ? s : undefined;
};

/** Valida lo que leyó la IA. Solo quedan descuentos sobre medicamentos. */
export function parseBanner(json: unknown, today: string): BannerDeal[] {
  const list = (json as { descuentos?: unknown } | null)?.descuentos;
  if (!Array.isArray(list)) return [];
  return list.slice(0, 6).flatMap((x): BannerDeal[] => {
    const d = x as Record<string, unknown> | null;
    if (!d || d.medicamentos !== true) return [];
    const percent = typeof d.porcentaje === "number" && d.porcentaje >= 3 && d.porcentaje <= 90 ? Math.round(d.porcentaje) : undefined;
    const who = text(d.con, 60);
    if (!percent && !who) return [];
    const days = Array.isArray(d.dias) ? [...new Set(d.dias.map((n) => DAY.indexOf(foldText(String(n)).trim())).filter((n) => n >= 0))] : [];
    // Nombró fechas que no se entienden: sin saber cuándo vale, no sirve.
    const from = near(d.desde, today);
    const until = near(d.hasta, today);
    if ((text(d.desde, 20) && !from) || (text(d.hasta, 20) && !until) || (from && until && from > until)) return [];
    return [{ ...(who && { who }), ...(percent && { percent }), days, ...(from && { from }), ...(until && { until }), on: text(d.sobre, 90) ?? "Medicamentos", ...(text(d.donde, 60) && { where: text(d.donde, 60) }) }];
  });
}

/** ¿Vale hoy? `soon`: vale otro día de la semana. `undefined`: ya terminó. */
export function bannerWhen(b: BannerDeal, today: string): "today" | "soon" | undefined {
  if (b.until && b.until < today) return undefined;
  if (!b.until && b.from && b.from < today && !b.days.length) return undefined;
  if (b.from && b.from > today) return "soon";
  if (b.from || b.until) return "today";
  return !b.days.length || b.days.includes(new Date(`${today}T12:00:00Z`).getUTCDay()) ? "today" : "soon";
}

// ─── Telegram ────────────────────────────────────────────────────────────────

const PHARMACY_WORD = /\b(?:farmacias?|ahumada|cruz ?verde|salcobrand|meki|dr\.? ?simi|farmex|ecofarmacias|novasalud)\b/;
const DEAL_WORD = /\d ?%|\b(?:dcto|dscto|descuento|descto|cupon|codigo|rutpay|fonasa|\d+ ?(?:mil|lucas)|2x1|3x2)\b/;

/**
 * Comentario útil sobre descuentos de farmacias en general ("5mil con la tarjeta salcobrand"): no una pregunta ni la
 * oferta de un producto suelto.
 */
export function isPharmacyTip(message: string): boolean {
  const t = foldText(message);
  return t.length <= 700 && PHARMACY_WORD.test(t) && DEAL_WORD.test(t) && !/\?|->|→|precio historico|historial|vendedor|alguien (?:sabe|tiene)/.test(t);
}

/** Primeras líneas legibles de un mensaje: sin links, historial de precios ni llamados a visitar el canal. */
export function messageSnippet(message: string, max = 200): string {
  const t = message
    .split(/\n?\s*(?:Precio hist[oó]rico|Historial\b)/i)[0]!
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\b(?:VER )?PRODUCTO\b(?: \(\d+\))?/g, " ")
    .replace(/^[^\p{L}\d$#]*(?:[A-C]Rank)?\s*/iu, "")
    .replace(/\p{Extended_Pictographic}|\u{FE0F}/gu, " ")
    .replace(/\s+/g, " ")
    .replace(/[\s|·-]+$/, "")
    .trim();
  return t.length > max ? `${t.slice(0, max).replace(/\s+\S*$/, "")}…` : t;
}
