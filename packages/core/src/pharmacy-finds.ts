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

/** Portada de Salcobrand: un anuncio por destino, en su versión de celular (la segunda; la primera es la ancha). */
export function salcobrandBanners(html: string, limit = 20): string[] {
  const byLink = new Map<string, string[]>();
  for (const m of html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>((?:(?!<\/a>)[\s\S]){0,1500})/g)) {
    const link = m[1]!.replace(/[?#].*$/, "").replace(/^https:\/\/salcobrand\.cl/, "");
    // Los que llevan a un producto suelto no son descuentos generales.
    if (link.startsWith("/products/")) continue;
    for (const img of m[2]!.matchAll(/https:\/\/static\.salcobrand\.cl\/home_page_features\/\d+\/original_webp\/[^"'\s]+/g)) {
      const list = byLink.get(link) ?? [];
      const url = img[0].replace(/&amp;/g, "&");
      if (!list.includes(url)) list.push(url);
      byLink.set(link, list);
    }
  }
  const first = (link: string) => (/fonasa|cenabast|generico|misalcobrand|banco|bci|mach|lider|medicament/i.test(link) ? 0 : 1);
  return [...byLink].sort((a, b) => first(a[0]) - first(b[0])).map(([, l]) => l[1] ?? l[0]!).slice(0, limit);
}

/** Portada de Cruz Verde, ya armada en el navegador: anuncios grandes y franjas, no las tarjetas de marcas. */
export function cruzVerdeBanners(items: { src: string; link: string }[], limit = 20): string[] {
  const first = (x: { src: string; link: string }) => (/banco|spin|tarjeta|club|medicament|fonasa|scotia|estado|lunes|jueves/i.test(`${x.src} ${x.link}`) ? 0 : 1);
  const ok = items.filter((x) => /^https:\/\/images\.ctfassets\.net\/[^?]+\.(?:webp|png|jpe?g)/i.test(x.src) && /promo_creative=Banner-(?:Home|Huincha)/i.test(x.link));
  return [...new Set(ok.sort((a, b) => first(a) - first(b)).map((x) => x.src.replace(/\?.*$/, "")))].slice(0, limit);
}

/**
 * Descuentos del Club Cruz Verde: su página los escribe como texto ("Exclusivo Farmacias / Lunes / 25% / dcto. /
 * Tarjetas Banco de Chile / En medicamentos y vitaminas"), así que no hace falta la IA.
 */
export function parseCruzVerdeClub(pageText: string): BannerDeal[] {
  const lines = pageText.split("\n").map((l) => l.trim()).filter(Boolean);
  return lines.flatMap((line, i): BannerDeal[] => {
    const percent = Number(line.match(/^(\d{1,2}) ?%$/)?.[1]);
    const days = DAY.flatMap((d, n) => (foldText(lines[i - 1] ?? "").split(/[^a-z]+/).includes(d) ? [n] : []));
    if (!percent || !days.length || !/^dcto/i.test(lines[i + 1] ?? "")) return [];
    const [a = "", b = ""] = lines.slice(i + 2, i + 4);
    const own = /medicament/i.test(a);
    const on = own ? a : b.replace(/^en /i, "");
    if (!/medicament/i.test(on)) return [];
    const where = lines[i - 2]?.match(/^Exclusivo (?:Farmacias|Online)$/i)?.[0];
    return [{ who: own ? "Club Cruz Verde" : a.slice(0, 60), percent, days, on: on.charAt(0).toUpperCase() + on.slice(1, 90), ...(where && { where }) }];
  });
}

export const bannerPrompt = (today: string) => `Eres un asistente que lee banners de una farmacia chilena. Hoy es ${today}.
Responde SOLO un JSON: {"descuentos": [{"con": "...", "porcentaje": 40, "es_hasta": false, "dias": ["viernes"], "desde": "2026-12-24", "hasta": "2026-12-25", "sobre": "...", "medicamentos": true, "donde": "..."}]}.
- Un elemento por cada descuento que se vea. Si el banner no anuncia descuentos, responde {"descuentos": []}.
- "con": con qué se obtiene (banco, tarjeta, app, código, Fonasa, Cenabast, club). null si es para todos.
- "porcentaje": el número que aparece; null si no aparece. "es_hasta": true si dice "hasta 40%".
- "dias": días de la semana en que vale siempre ("todos los viernes"); [] si no lo dice o si es todos los días.
- "desde" y "hasta": solo si el banner nombra fechas ("jueves 24 y viernes 25", "válida hasta el 31 de diciembre"), como aaaa-mm-dd; si no, null.
- "sobre": a qué categorías o marcas aplica, como aparece. "medicamentos": true solo si nombra medicamentos o remedios.
- "donde": dónde vale, si lo dice ("Exclusivo farmacias"); si no, null.
- No inventes nada que no se vea en la imagen.`;

export interface BannerDeal {
  who?: string;
  percent?: number;
  /** "Hasta 55%": depende del producto. */
  upTo?: boolean;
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
/** Los banners gritan: "MI SALCOBRAND" → "Mi Salcobrand". Las siglas cortas (BCI, CMR) quedan igual. */
const calm = (s: string | undefined, name = false) =>
  !s || s.length < 5 || /\p{Ll}/u.test(s) ? s : name ? s.toLowerCase().replace(/(^|\s)\p{L}/gu, (m) => m.toUpperCase()) : s.charAt(0) + s.slice(1).toLowerCase();
/** Una fecha muy pasada o muy lejana es un error de lectura. Hay promociones que vencen al final del año siguiente. */
const near = (v: unknown, today: string, ahead: number) => {
  const s = typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v) ? v : undefined;
  const days = s ? (Date.parse(s) - Date.parse(today)) / 86_400_000 : NaN;
  return days >= -62 && days <= ahead ? s : undefined;
};

/** Valida lo que leyó la IA. Solo quedan descuentos sobre medicamentos. */
export function parseBanner(json: unknown, today: string): BannerDeal[] {
  const list = (json as { descuentos?: unknown } | null)?.descuentos;
  if (!Array.isArray(list)) return [];
  return list.slice(0, 6).flatMap((x): BannerDeal[] => {
    const d = x as Record<string, unknown> | null;
    if (!d || d.medicamentos !== true) return [];
    const percent = typeof d.porcentaje === "number" && d.porcentaje >= 3 && d.porcentaje <= 90 ? Math.round(d.porcentaje) : undefined;
    const who = calm(text(d.con, 60), true);
    if (!percent && !who) return [];
    const named = Array.isArray(d.dias) ? [...new Set(d.dias.map((n) => DAY.indexOf(foldText(String(n)).trim())).filter((n) => n >= 0))] : [];
    const days = named.length === 7 ? [] : named;
    // Nombró fechas que no se entienden: sin saber cuándo vale, no sirve.
    const from = near(d.desde, today, 62);
    const until = near(d.hasta, today, 400);
    if ((text(d.desde, 20) && !from) || (text(d.hasta, 20) && !until) || (from && until && from > until)) return [];
    return [{ ...(who && { who }), ...(percent && { percent }), ...(percent && d.es_hasta === true && { upTo: true }), days, ...(from && { from }), ...(until && { until }), on: calm(text(d.sobre, 90)) ?? "Medicamentos", ...(text(d.donde, 60) && { where: text(d.donde, 60) }) }];
  });
}

/** ¿Vale hoy? `soon`: vale otro día de la semana. `undefined`: ya terminó. */
export function bannerWhen(b: BannerDeal, today: string): "today" | "soon" | undefined {
  if (b.until && b.until < today) return undefined;
  if (!b.until && b.from && b.from < today && !b.days.length) return undefined;
  if (b.from && b.from > today) return "soon";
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
