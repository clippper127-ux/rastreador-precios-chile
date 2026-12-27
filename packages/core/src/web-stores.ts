import type { TavilyPage } from "./llm";
import { foldText, matchesQuery, type ParsedQuery } from "./search";

/*
 * Tiendas que la app no conoce: el buscador de internet (Tavily) entrega fichas de producto en sitios chilenos y de
 * cada una se lee el precio en su propia página. Las que no se dejan leer se muestran como link, sin precio.
 */

/** Ya se consultan directo, o no son la tienda que vende (comparadores, redes, videos). */
const SKIP = /(^|\.)(falabella|mercadolibre|sodimac|hites|lapolar|solotodo|knasta|instagram|facebook|tiktok|youtube|pinterest|yapo|descuentorata|buscaofertachile|pasaporcaja|myshopify|redperfumes)\./;
/** Marcadas como peligrosas por un antivirus (Avast, 2026-12-26). No se visitan ni se enlazan. */
const UNSAFE = new Set(["cosmetic.cl", "preunic.cl"]);
/** Sus páginas rechazan la lectura automática: se enlazan sin precio. */
const LINK_ONLY = new Set(["simple.ripley.cl", "ripley.cl", "paris.cl", "lider.cl", "super.lider.cl", "tottus.cl"]);

export interface WebStorePage {
  url: string;
  host: string;
  title: string;
  /** Se intenta leer su precio. */
  readable: boolean;
}

const hostOf = (u: URL) => u.hostname.toLowerCase().replace(/^www\./, "");
/** "loreal-tecni-art-cera-web-150-ml" de la dirección: a veces dice más que el título. */
const slugWords = (u: URL) => decodeURIComponent(u.pathname.split("/").filter((p) => p.length > 8).at(-1) ?? "").replace(/\.html?$/, "").replace(/[-_]+/g, " ");

/** ¿La página es de lo buscado? Por su título o por su dirección. */
export function pageMatches(q: ParsedQuery, title: string, url: string): boolean {
  try {
    return matchesQuery(q, title) || matchesQuery(q, slugWords(new URL(url)));
  } catch {
    return false;
  }
}

/** Sin el nombre de la tienda al final ("… 150ML - Sally Beauty"), salvo que ahí esté parte de lo buscado. */
function cleanTitle(title: string, q: ParsedQuery): string {
  const main = title.split(/\s[|–]\s/)[0]!.trim();
  const short = main.replace(/\s-\s[^-]{2,40}$/, "").trim();
  return matchesQuery(q, short) ? short : main;
}

/** Fichas de producto en tiendas chilenas, una por tienda. `known`: dominios que ya se consultaron. */
export function webStorePages(pages: Pick<TavilyPage, "url" | "title">[], q: ParsedQuery, known: Set<string>): WebStorePage[] {
  const out = new Map<string, WebStorePage>();
  for (const p of pages) {
    if (!p.title || !URL.canParse(p.url)) continue;
    const u = new URL(p.url);
    const host = hostOf(u);
    if (u.protocol !== "https:" || !host.endsWith(".cl") || SKIP.test(`${host}.`) || SKIP.test(host) || UNSAFE.has(host) || known.has(host) || out.has(host)) continue;
    // La portada, un listado o un blog no son una ficha.
    if (u.pathname.length < 9 || /\/(blog|blogs|search|buscar|collections|categoria|category|tag|marcas?|brand)(\/[^/]*)?\/?$/i.test(u.pathname) || !pageMatches(q, p.title, p.url)) continue;
    u.search = "";
    u.hash = "";
    out.set(host, { url: u.toString(), host, title: cleanTitle(p.title, q), readable: !LINK_ONLY.has(host) });
  }
  return [...out.values()];
}

/** Cadenas y marcas que la gente reconoce. Las demás se muestran aparte, para no mezclar tiendas desconocidas. */
const WELL_KNOWN = new Set(
  (
    "paris falabella ripley lider walmart hites lapolar abc abcdin easy sodimac jumbo santaisabel tottus unimarc acuenta mercadolibre pcfactory spdigital winpy microplay weplay zmart " +
    "sallybeauty maicao dbs dbsbeautystore pichara salcobrand cruzverde farmaciasahumada ahumada drsimi loccitane sephora kiehls natura avon " +
    "vans nike adidas puma converse skechers reebok newbalance underarmour asics belsport bold hushpuppies columbia merrell bata doite lippi thenorthface patagonia crocs levis zara hm mango tricot corona decathlon sparta marathon " +
    "samsung apple sony lg xiaomi huawei motorola lenovo hp philips oster bosch electrolux mademsa fensa somela thomas ursus entel movistar claro wom maconline " +
    "casaideas ikea construmart imperial rosen cic antartica buscalibre feriachilena petco superzoo clubdeperrosygatos lego nintendo playstation"
  ).split(" "),
);

/** "Sallybeauty.cl", "Tienda Samsung Chile" y "HITES" se reconocen igual. */
export function isWellKnownStore(name: string): boolean {
  const words = foldText(name).replace(/\.(cl|com).*$/, "").split(/[^a-z0-9]+/).filter((w) => w && !/^(tienda|online|chile|store|oficial)$/.test(w));
  return WELL_KNOWN.has(words.join(""));
}

/** "allisonbelleza.cl" → "Allisonbelleza". */
export const hostName = (host: string) => {
  const s = host.replace(/^(simple|super|tienda)\./, "").replace(/\.cl$/, "");
  return s.charAt(0).toUpperCase() + s.slice(1);
};
