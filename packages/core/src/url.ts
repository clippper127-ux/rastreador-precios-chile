// Tracking de campañas y anuncios (Google Ads: gad_*, hsa_*; Meta, Mailchimp, Google Analytics...).
const TRACKING_PARAMS = /^(utm_|gad_|hsa_|fbclid$|gclid$|gbraid$|wbraid$|dclid$|msclkid$|mc_|_ga$|_gl$|ref$|srsltid$)/i;

/**
 * Normaliza la URL de un listing para que la misma ficha no se guarde dos veces:
 * https, host en minúsculas sin "www.", sin hash, sin parámetros de tracking y sin "/" final.
 */
export function normalizeListingUrl(input: string): string {
  const url = new URL(input.trim());
  url.protocol = "https:";
  url.hostname = url.hostname.toLowerCase().replace(/^www\./, "");
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (TRACKING_PARAMS.test(key)) url.searchParams.delete(key);
  }
  url.searchParams.sort();
  if (url.pathname.length > 1 && url.pathname.endsWith("/")) {
    url.pathname = url.pathname.replace(/\/+$/, "");
  }
  return url.toString();
}

/** Tiendas que sin "www." mandan a la portada (Falabella), no responden (La Polar, Sodimac) o dan una vuelta de más. */
const WITH_WWW = new Set(
  "falabella.com paris.cl lider.cl hites.com abc.cl abcdin.cl jumbo.cl santaisabel.cl lapolar.cl pcfactory.cl vans.cl zapatos.cl belsport.cl sodimac.cl tottus.cl easy.cl ripley.cl mercadolibre.cl".split(" "),
);

/** Link para abrir en la tienda. Los guardados van sin "www." (sirve para no repetirlos) y así no siempre abren la ficha. */
export function storeHref(url: string): string {
  return url.replace(/^https?:\/\/([^/?#:]+)(?=[/?#]|$)/i, (all, host: string) => (WITH_WWW.has(host.toLowerCase()) ? `https://www.${host.toLowerCase()}` : all));
}

/** Dominio registrable aproximado (suficiente para tiendas .cl / .com). */
export function hostOf(input: string): string {
  return new URL(input).hostname.toLowerCase().replace(/^www\./, "");
}

export function hostMatches(input: string, domain: string): boolean {
  try {
    const host = hostOf(input);
    return host === domain || host.endsWith(`.${domain}`);
  } catch {
    return false;
  }
}
