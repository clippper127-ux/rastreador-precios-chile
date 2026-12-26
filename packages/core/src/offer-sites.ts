import { foldText } from "./search";

/*
 * Sitios chilenos de ofertas que prohíben copiar su contenido con programas (condiciones revisadas el 2026-12-26):
 * nunca se leen, solo se abre su buscador en otra pestaña con lo que escribió la persona.
 */

export interface OfferSiteLink {
  name: string;
  url: string;
}

/** "¿Dónde más buscar este producto?" */
export function productSites(query: string): OfferSiteLink[] {
  const q = encodeURIComponent(query.trim());
  return [
    { name: "BuscaOfertaChile", url: `https://buscaofertachile.cl/?q=${q}` },
    { name: "Pasa por Caja", url: `https://pasaporcaja.cl/buscar?q=${q}` },
  ];
}

/** Página de BuscaOfertaChile con los cupones y ofertas de cada tienda (nombre sin espacios ni tildes → su página). */
const COUPON_PAGES: Record<string, string> = {
  mercadolibre: "cupon-mercado-libre-hoy",
  paris: "codigo-descuento-paris",
  falabella: "cupones-falabella",
  aliexpress: "cupones-aliexpress",
  abc: "tienda/abc",
  asics: "tienda/asics",
  azaleia: "tienda/azaleia",
  clubsamsung: "tienda/club-samsung",
  cocha: "tienda/cocha",
  columbia: "tienda/columbia",
  lenovo: "tienda/lenovo",
  lg: "tienda/lg",
  nike: "tienda/nike",
  reuse: "tienda/reuse",
  samsung: "tienda/samsung",
  saramonic: "tienda/saramonic",
  shein: "tienda/shein",
  simlocal: "tienda/sim-local",
  sodimac: "tienda/sodimac",
};

/** Sus cupones de esa tienda; si no tiene una página para ella, su portada, donde están todas (`exact: false`). */
export function couponSite(store: string): OfferSiteLink & { exact: boolean } {
  const key = foldText(store).replace(/\.(cl|com)\b/g, "").replace(/[^a-z0-9]/g, "");
  const page = Object.hasOwn(COUPON_PAGES, key) ? COUPON_PAGES[key] : undefined;
  return { name: "BuscaOfertaChile", url: `https://buscaofertachile.cl/${page ? `${page}/` : ""}`, exact: !!page };
}
