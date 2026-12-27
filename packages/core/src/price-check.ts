import type { LlmProvider } from "./llm";
import { formatCLP } from "./price";
import { matchesQuery, type ParsedQuery } from "./search";
import type { PriceHistory, SearchResult } from "./types";

/*
 * Tiendas que no le responden al servidor (Falabella, Ripley, Paris, Lider…) y su precio más bajo registrado, con el
 * servicio Chile Retail Data de Apify. Usa la clave gratis de la persona y se detiene al acabarse su saldo.
 */

const API = "https://api.apify.com/v2";
/** Lo que trae gratis el plan de Apify cada mes. La app no pasa de aquí aunque la cuenta permita más. */
export const APIFY_FREE_USD = 5;
/** Productos por consulta (US$0,005 cada uno) y tope de cobro que se le pide a Apify. */
const MAX_ITEMS = 15;
const MAX_CHARGE_USD = 0.08;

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

/** Nombre de la tienda en el servicio → tienda de la app. */
const STORES: Record<string, string> = { falabella: "falabella", ripley: "ripley", paris: "paris", hites: "hites", abc: "abcdin", jumbo: "jumbo", lider: "lider" };
const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : undefined);

/** Filas del servicio → resultados del buscador, cada uno con su historial. Solo lo que corresponde a la búsqueda. */
export function parsePriceCheck(rows: unknown, q: ParsedQuery, today: string): SearchResult[] {
  if (!Array.isArray(rows)) return [];
  return (rows as Record<string, unknown>[]).flatMap((r): SearchResult[] => {
    const storeId = STORES[String(r?.store)];
    const title = text(r?.name);
    const price = num(r?.price);
    if (!storeId || !title || !price || typeof r.url !== "string" || !r.url.startsWith("https://")) return [];
    const brand = text(r.brand);
    if (!matchesQuery(q, title, brand)) return [];
    const s = (r.priceStats ?? {}) as Record<string, unknown>;
    const minDate = day(s.minPriceDate);
    // Mínimo recién alcanzado, o el mismo de hace semanas (por ejemplo, el de Black Friday).
    const fresh = minDate != null && Date.parse(today) - Date.parse(minDate) <= 14 * DAY_MS;
    const verdict: PriceHistory["verdict"] =
      s.verdict === "historical_low" ? (fresh ? "low" : "repeat") : s.verdict === "near_low" ? "near" : s.verdict === "above_low" ? "above" : "unknown";
    const [card, internet, regular] = [num(r.cardPrice), num(r.internetPrice), num(r.regularPrice)];
    const sale = internet && regular && internet < regular;
    const seller = text(r.seller);
    return [
      {
        storeId,
        // Vienen con "//" de más y marcas de seguimiento.
        url: r.url.replace(/([^:])\/{2,}/g, "$1/").replace(/[?#].*$/, ""),
        title,
        brand,
        imageUrl: typeof r.imageUrl === "string" && r.imageUrl.startsWith("https://") ? r.imageUrl : undefined,
        priceNormal: sale ? regular : (internet ?? regular ?? (card ? undefined : price)),
        priceOffer: sale ? internet : undefined,
        priceCard: card && card !== internet ? card : undefined,
        stockStatus: "in_stock",
        ...(seller && { seller, sellerType: "third_party" as const }),
        history: { verdict, minPrice: num(s.minPrice), minDate, since: day(s.firstSeen) },
      },
    ];
  });
}

const shortDate = (iso: string, today: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"][m! - 1]}${today.startsWith(String(y)) ? "" : ` ${y}`}`;
};

/** El veredicto en una frase. */
export function verdictText(i: PriceHistory, today = new Date().toISOString()): string {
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
export async function priceCheck(p: LlmProvider, q: ParsedQuery, today: string, fetchImpl: typeof fetch = fetch): Promise<SearchResult[]> {
  if ((await apifyLeft(p, fetchImpl)) < MAX_CHARGE_USD) throw new Error("sin saldo");
  const res = await fetchImpl(`${p.url}?maxTotalChargeUsd=${MAX_CHARGE_USD}&timeout=20`, {
    method: "POST",
    headers: { ...auth(p), "Content-Type": "application/json" },
    body: JSON.stringify({ operation: "search", searchTerms: [q.raw.replace(/\bps\s?([345])\b/gi, "playstation $1")], maxItems: MAX_ITEMS, maxItemsPerStore: 3, onlyAvailable: true }),
    signal: AbortSignal.timeout(25_000),
  });
  if (res.status === 402) throw new Error("sin saldo");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return parsePriceCheck(await res.json(), q, today);
}
