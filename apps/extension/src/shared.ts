import type { CapturedProduct } from "@rastreador/core";

export interface Settings {
  apiUrl: string;
  token: string;
  collapsed?: boolean;
}

export const DEFAULT_API = "https://rastreador-precios-chile.vercel.app";

export async function getSettings(): Promise<Settings> {
  const s = (await chrome.storage.local.get(["apiUrl", "token", "collapsed"])) as Partial<Settings>;
  return { apiUrl: (s.apiUrl || DEFAULT_API).replace(/\/+$/, ""), token: s.token ?? "", collapsed: s.collapsed };
}

export type Msg =
  | { type: "capture"; capture: CapturedProduct; follow: boolean }
  | { type: "searchCapture"; pageUrl: string; query?: string; results: CapturedProduct[] }
  /** Remedios leídos en una farmacia que abriste desde la app: van directo a esa página, no al servidor. */
  | { type: "pharmacy"; id: string; query: string; results: CapturedProduct[] }
  | { type: "ping" }
  /** La búsqueda abierta desde la app no encontró productos (o la tienda pidió verificación). */
  | { type: "searchEmpty"; pageUrl: string };

/** Búsqueda en varias tiendas pedida desde la app (puente → background, por un "port"). */
export const SEARCH_ALL_PORT = "searchAll";
export interface SearchAllRequest {
  query: string;
  stores: { id: string; name: string; url: string }[];
}
export type SearchAllProgress =
  | { type: "started"; count: number }
  | { type: "store"; id: string; status: "searching" | "done" | "empty" | "timeout" | "error"; count?: number }
  | { type: "error"; message: string }
  | { type: "finished" };

export interface IngestResponse {
  tracked?: boolean;
  changed?: boolean;
  productId?: string;
  storeName?: string;
  minPrice90d?: number;
  points?: { t: number; price: number }[];
  error?: string;
  /** Agregado por el background: dirección de la app para el link "Ver en Rastreador". */
  appUrl?: string;
  status?: number;
  /** Respuesta de /api/search-capture. */
  count?: number;
  query?: string;
}
