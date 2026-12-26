import {
  classifyPriceCandidates,
  falabellaFromSearchItem,
  isInternationalItem,
  normalizeListingUrl,
  pharmacyPrices,
  queryFromSearchUrl,
  toCLP,
  visitPharmacyForUrl,
  type CapturedProduct,
  type ExtensionStore,
} from "@rastreador/core";
import { collectCandidates } from "./dom";

/*
 * Páginas de resultados de búsqueda de las tiendas que bloquean al servidor.
 * Solo lee lo que el usuario está viendo; se envía a la app cuando el usuario lo pide
 * (o automáticamente si abrió esta búsqueda desde la app, con #rq=<consulta>).
 */

const RQ_KEY = "rastreador:rq";

/** Consulta pedida desde la app: viene en #rq= y se guarda por pestaña (las tiendas cambian la URL al navegar). */
export function queryFromApp(): string | undefined {
  const m = location.hash.match(/[#&]rq=([^&]+)/);
  if (m) {
    const q = decodeURIComponent(m[1]!).slice(0, 120);
    try {
      sessionStorage.setItem(RQ_KEY, q);
    } catch {
      /* almacenamiento bloqueado */
    }
    return q;
  }
  try {
    return sessionStorage.getItem(RQ_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

export function isSearchPage(store: ExtensionStore): boolean {
  if (store.productPath.test(location.pathname)) return false;
  return !!queryFromSearchUrl(location.href) || !!queryFromApp();
}

const firstHref = location.href;

function falabellaResults(store: ExtensionStore): CapturedProduct[] {
  // __NEXT_DATA__ solo es válido si no hubo navegación interna desde la carga.
  if (location.href !== firstHref) return [];
  try {
    const nd = JSON.parse(document.getElementById("__NEXT_DATA__")?.textContent ?? "null");
    const results = nd?.props?.pageProps?.results;
    return Array.isArray(results) ? results.filter((r) => r?.url && r?.displayName && !isInternationalItem(r)).map((r: Parameters<typeof falabellaFromSearchItem>[0]) => falabellaFromSearchItem(r, store)) : [];
  } catch {
    return [];
  }
}

/** Tarjeta de producto: sube desde el link hasta un contenedor con precio y poco texto. */
function tileFor(a: Element): HTMLElement | null {
  let el: HTMLElement | null = a as HTMLElement;
  for (let i = 0; i < 7 && el; i++) {
    const text = el.innerText ?? "";
    if (/\$\s?\d/.test(text) && text.length < 1500) return el;
    el = el.parentElement;
  }
  return null;
}

/**
 * Nombre del producto en la tarjeta. Orden de preferencia (no "el más largo": en varias tiendas el link
 * envuelve toda la tarjeta y su texto incluye precios y cuotas): nombre/título → alt de imagen → title → link.
 */
function titleIn(tile: HTMLElement, a: HTMLAnchorElement): string {
  // En las tiendas VTEX "productBrandName" es la marca (o el laboratorio), no el producto.
  const named = [...tile.querySelectorAll("[class*=name i]:not([class*=productBrandName]),[class*=title i],h2,h3,h4")]
    .map((e) => e.textContent?.trim())
    .find((t) => !!t && t.length > 5 && t.length <= 150 && !t.includes("$"));
  const candidates = [named, tile.querySelector("img")?.getAttribute("alt"), a.getAttribute("title"), a.textContent?.trim()];
  const ok = candidates.find((t): t is string => !!t && t.length > 5 && t.length <= 150 && !t.includes("$"));
  return ok?.replace(/\s+/g, " ").trim() ?? "";
}

/**
 * Precios de una tarjeta de Mercado Libre con sus propias clases: "--previous" es el precio anterior y
 * "poly-price__current" (o la 2ª línea en el diseño antiguo) el actual. Nunca las cuotas.
 */
function mlPrices(card: HTMLElement): Pick<CapturedProduct, "priceNormal" | "priceOffer" | "priceCard"> | undefined {
  const num = (el: Element | null) => (el ? toCLP(el.textContent?.trim() ?? "") : undefined);
  const prev = num(card.querySelector(".andes-money-amount--previous .andes-money-amount__fraction, s .andes-money-amount__fraction"));
  const current =
    num(card.querySelector(".poly-price__current .andes-money-amount__fraction, .ui-search-price__second-line .andes-money-amount__fraction")) ??
    num(
      [...card.querySelectorAll(".andes-money-amount__fraction")].find(
        (e) => !e.closest(".andes-money-amount--previous, s, [class*=installments i]"),
      ) ?? null,
    );
  if (current == null) return undefined;
  return prev != null && prev > current ? { priceNormal: prev, priceOffer: current } : { priceNormal: current };
}

function genericResults(store: ExtensionStore): CapturedProduct[] {
  const seen = new Set<string>();
  const out: CapturedProduct[] = [];
  for (const a of document.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    let url: string;
    try {
      const u = new URL(a.href);
      if (!store.productPath.test(u.pathname)) continue;
      u.search = "";
      url = normalizeListingUrl(u.toString());
    } catch {
      continue;
    }
    if (seen.has(url)) continue;
    const tile = tileFor(a);
    if (!tile) continue;
    // Mercado Libre: la tarjeta completa (foto + datos) dice si es compra internacional; esas no se toman.
    const card = store.id === "mercadolibre" ? (a.closest<HTMLElement>("li, .poly-card, .ui-search-result") ?? tile) : tile;
    if (store.id === "mercadolibre" && /internacional/i.test(card.innerText ?? "")) {
      seen.add(url);
      continue;
    }
    const title = titleIn(tile, a);
    const prices = (store.id === "mercadolibre" ? mlPrices(card) : undefined) ?? (visitPharmacyForUrl(url) ? pharmacyPrices : classifyPriceCandidates)(collectCandidates(tile));
    if (!title || (prices.priceNormal ?? prices.priceOffer) == null) continue;
    seen.add(url);
    const seller = tile.innerText.match(/vendido por\s*:?\s*([^\n]{2,40})/i)?.[1]?.trim();
    out.push({
      url,
      title,
      imageUrl: imageIn(tile) ?? imageNear(tile, a, store),
      ...prices,
      cardName: prices.priceCard != null ? store.cardName : undefined,
      stockStatus: /agotado|sin stock/i.test(tile.innerText) ? "out_of_stock" : "in_stock",
      seller,
      sellerType: seller ? (store.ownSellers.test(seller) ? "store" : "third_party") : undefined,
    });
    if (out.length >= 48) break;
  }
  return out;
}

/**
 * Foto del producto. Las tiendas cargan las imágenes "al hacer scroll" (lazy): en una pestaña de fondo
 * el src es un marcador (data:… o gif vacío) y la foto real está en data-src / data-srcset / srcset.
 */
function imageIn(tile: HTMLElement): string | undefined {
  for (const img of tile.querySelectorAll("img")) {
    const srcset = img.getAttribute("data-srcset") ?? img.getAttribute("srcset") ?? "";
    const candidates = [
      img.getAttribute("data-src"),
      img.getAttribute("data-lazy"),
      img.getAttribute("data-original"),
      srcset.split(",")[0]?.trim().split(/\s+/)[0],
      img.currentSrc,
      img.src,
    ];
    for (const c of candidates) {
      if (!c || c.startsWith("data:") || /blank|placeholder|spacer|1x1|\.gif(\?|$)/i.test(c)) continue;
      try {
        const u = new URL(c, location.href);
        if (u.protocol === "https:") return u.toString();
      } catch {
        /* sigue con el siguiente */
      }
    }
  }
  return undefined;
}

/**
 * Foto en la tarjeta completa: en Mercado Libre la foto está en una columna y el título/precio en otra.
 * Sube desde el bloque del precio mientras el contenedor siga siendo de UN solo producto (links a una sola ficha).
 */
function imageNear(tile: HTMLElement, a: HTMLAnchorElement, store: ExtensionStore): string | undefined {
  const own = a.href.split(/[?#]/)[0];
  let el: HTMLElement | null = tile.parentElement;
  for (let i = 0; i < 4 && el; i++) {
    const others = [...el.querySelectorAll<HTMLAnchorElement>("a[href]")].some((x) => {
      const h = x.href.split(/[?#]/)[0];
      try {
        return h !== own && store.productPath.test(new URL(h!).pathname);
      } catch {
        return false;
      }
    });
    if (others) return undefined; // ya abarca otro producto: la foto podría no ser la suya
    const img = imageIn(el);
    if (img) return img;
    el = el.parentElement;
  }
  return undefined;
}

export function captureSearchResults(store: ExtensionStore): CapturedProduct[] {
  if (store.platform === "falabella") {
    const fromData = falabellaResults(store);
    if (fromData.length) return fromData;
  }
  return genericResults(store);
}
