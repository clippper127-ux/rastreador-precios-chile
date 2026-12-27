import type { LlmProvider } from "./llm";
import { formatCLP } from "./price";
import { matchesQuery, type ParsedQuery } from "./search";

/*
 * "¿Son ofertas reales?": precio de hoy contra el mínimo registrado, con el actor Chile Retail Data de Apify
 * (Falabella, Ripley, Paris, Hites, ABC, Jumbo y Lider). Usa la clave gratis de la persona y solo cuando toca el botón.
 */

const API = "https://api.apify.com/v2";
/** Lo que trae gratis el plan de Apify cada mes. La app no pasa de aquí aunque la cuenta permita más. */
export const APIFY_FREE_USD = 5;
/** Productos por consulta (US$0,005 cada uno) y tope de cobro que se le pide a Apify. */
const MAX_ITEMS = 15;
const MAX_CHARGE_USD = 0.08;

export type PriceVerdict = "low" | "repeat" | "near" | "above" | "unknown";

export interface PriceCheckItem {
  store: string;
  title: string;
  url: string;
  price: number;
  /** El precio es con la tarjeta de la tienda. */
  withCard: boolean;
  /** "Antes" que publica la tienda. */
  before?: number;
  verdict: PriceVerdict;
  minPrice?: number;
  /** AAAA-MM-DD */
  minDate?: string;
  since?: string;
}

const auth = (p: LlmProvider) => ({ Authorization: `Bearer ${p.key ?? ""}` });

/** Dólares del plan gratis que quedan este mes (no gasta nada). Lanza con el código HTTP si la clave no sirve. */
export async function apifyLeft(p: LlmProvider, fetchImpl: typeof fetch = fetch): Promise<number> {
  const res = await fetchImpl(`${API}/users/me/limits`, { headers: auth(p), signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const d = ((await res.json()) as { data?: { limits?: { maxMonthlyUsageUsd?: number }; current?: { monthlyUsageUsd?: number } } }).data;
  const used = d?.current?.monthlyUsageUsd;
  // Sin saber cuánto se ha usado no se consulta: podría cobrar.
  if (typeof used !== "number") throw new Error("Apify no informó el consumo");
  return Math.max(0, Math.min(APIFY_FREE_USD, d?.limits?.maxMonthlyUsageUsd ?? APIFY_FREE_USD) - used);
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : undefined);
const day = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : undefined);
const DAY_MS = 86_400_000;

/** Filas del actor → lista para mostrar: solo lo que corresponde a la búsqueda, lo más conveniente primero. */
export function parsePriceCheck(rows: unknown, q: ParsedQuery, today: string): PriceCheckItem[] {
  if (!Array.isArray(rows)) return [];
  const out: PriceCheckItem[] = [];
  for (const r of rows as Record<string, unknown>[]) {
    const price = num(r?.price);
    if (typeof r?.name !== "string" || typeof r.url !== "string" || !r.url.startsWith("https://") || price == null) continue;
    if (!matchesQuery(q, r.name, typeof r.brand === "string" ? r.brand : undefined)) continue;
    const s = (r.priceStats ?? {}) as Record<string, unknown>;
    const minPrice = num(s.minPrice);
    const minDate = day(s.minPriceDate);
    const before = num(r.regularPrice);
    // Mínimo recién alcanzado, o el mismo de hace semanas (por ejemplo, el de Black Friday).
    const fresh = minDate != null && Date.parse(today) - Date.parse(minDate) <= 14 * DAY_MS;
    const verdict: PriceVerdict =
      s.verdict === "historical_low" ? (fresh ? "low" : "repeat") : s.verdict === "near_low" ? "near" : s.verdict === "above_low" ? "above" : "unknown";
    out.push({
      store: typeof r.storeName === "string" ? r.storeName : String(r.store ?? ""),
      title: r.name.slice(0, 200),
      url: r.url,
      price,
      withCard: num(r.cardPrice) === price && num(r.internetPrice) !== price,
      before: before && before > price ? before : undefined,
      verdict,
      minPrice,
      minDate,
      since: day(s.firstSeen),
    });
  }
  return out.sort((a, b) => a.price - b.price);
}

const shortDate = (iso: string, today: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"][m! - 1]}${today.startsWith(String(y)) ? "" : ` ${y}`}`;
};

/** El veredicto en una frase. */
export function verdictText(i: PriceCheckItem, today = new Date().toISOString()): string {
  const since = i.since ? ` desde el ${shortDate(i.since, today)}` : "";
  if (i.verdict === "low") return `Buen precio: el más bajo registrado${since}`;
  if (i.verdict === "repeat") return `Igual a su precio más bajo registrado${i.minDate ? ` (${shortDate(i.minDate, today)})` : ""}`;
  if (i.minPrice != null && (i.verdict === "near" || i.verdict === "above")) {
    const min = `${formatCLP(i.minPrice)}${i.minDate ? ` el ${shortDate(i.minDate, today)}` : ""}`;
    return i.verdict === "near" ? `Cerca de su mínimo (${min})` : `Ha estado más barato: ${min}`;
  }
  return "Todavía no hay historial suficiente";
}

/** Consulta pagada con el saldo gratis: como máximo US$0,08. */
export async function priceCheck(p: LlmProvider, q: ParsedQuery, today: string, fetchImpl: typeof fetch = fetch): Promise<PriceCheckItem[]> {
  if ((await apifyLeft(p, fetchImpl)) < MAX_CHARGE_USD) throw new Error("sin saldo");
  const res = await fetchImpl(`${p.url}?maxTotalChargeUsd=${MAX_CHARGE_USD}&timeout=40`, {
    method: "POST",
    headers: { ...auth(p), "Content-Type": "application/json" },
    body: JSON.stringify({ operation: "search", searchTerms: [q.raw], maxItems: MAX_ITEMS, maxItemsPerStore: 3, onlyAvailable: true }),
    signal: AbortSignal.timeout(45_000),
  });
  if (res.status === 402) throw new Error("sin saldo");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return parsePriceCheck(await res.json(), q, today);
}
