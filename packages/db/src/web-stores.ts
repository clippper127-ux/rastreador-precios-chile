import { hostName, matchesQuery, siteStoreId, tavilySearch, tokenize, webStorePages, type LlmProvider, type ParsedQuery, type SearchResult } from "@rastreador/core";
import { probeSite } from "./sites";

/** ¿Comparten la mayoría de las palabras del título más corto? */
function sameWords(a: string, b: string): boolean {
  const [x, y] = [new Set(tokenize(a)), new Set(tokenize(b))];
  return [...x].filter((w) => y.has(w)).length >= Math.max(2, Math.min(x.size, y.size) * 0.6);
}

/** Fichas que se leen por búsqueda. */
const MAX_PAGES = 14;
/** Tiempo para leerlas todas: las que no alcanzan quedan como link, sin frenar al resto. */
const READ_MS = 15_000;

export interface WebStoreFind {
  results: SearchResult[];
  names: Record<string, string>;
  /** Tiendas que lo tienen, pero cuya página no deja leer el precio. */
  links: { store: string; title: string; url: string }[];
}

/** Busca el producto en tiendas chilenas que la app no conoce (2 créditos de Tavily) y lee el precio en la página de cada una. */
export async function findWebStores(engine: LlmProvider, q: ParsedQuery, known: string[], opts: { search?: typeof tavilySearch; probe?: typeof probeSite; readMs?: number } = {}): Promise<WebStoreFind> {
  const search = opts.search ?? tavilySearch;
  const asked = await Promise.allSettled([`comprar ${q.raw} tienda Chile precio`, `${q.raw} .cl`].map((x) => search(engine, x, { maxResults: 20, timeoutMs: 9_000 })));
  const failed = asked.find((x) => x.status === "rejected");
  if (failed && asked.every((x) => x.status === "rejected")) throw failed.reason;
  const pages = webStorePages(asked.flatMap((x) => (x.status === "fulfilled" ? x.value : [])), q, new Set(known)).slice(0, MAX_PAGES);
  const out: WebStoreFind = { results: [], names: {}, links: [] };
  // Shopify (fichas en /products/) corta si se le pide mucho seguido, aunque sean tiendas distintas: esas van de a una.
  let shopify: Promise<unknown> = Promise.resolve();
  let over = false;
  const probe = (url: string) => {
    const read = () => (opts.probe ?? probeSite)(url);
    if (!url.includes("/products/")) return read();
    // Pasado el tiempo, las que seguían en la fila ya no se piden.
    const mine = shopify.then(() => (over ? undefined : read()));
    shopify = mine.catch(() => undefined);
    return mine;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((done) => {
    timer = setTimeout(() => {
      over = true;
      done(undefined);
    }, opts.readMs ?? READ_MS);
  });
  await Promise.all(
    pages.map(async (p) => {
      const link = { store: hostName(p.host), title: p.title, url: p.url };
      if (!p.readable) return void out.links.push(link);
      const r = await Promise.race([probe(p.url), late]);
      if (!r) return void out.links.push(link);
      // Página borrada: la tienda ya no lo vende. Bloqueada o sin precio legible: queda el link.
      if (!r.ok) console.warn(`Tienda ${p.host}: ${r.error.slice(0, 120)}`);
      if (!r.ok) return void (r.kind !== "not_found" && r.kind !== "robots" && out.links.push(link));
      const s = r.snapshot;
      if (s.priceNormal == null && s.priceOffer == null) return void out.links.push(link);
      // El precio tiene que ser del producto encontrado, no de otro que la página también muestre.
      if (!matchesQuery(q, s.title) && !sameWords(s.title, p.title)) return void out.links.push(link);
      const title = matchesQuery(q, s.title) || !matchesQuery(q, p.title) ? s.title : p.title;
      const storeId = siteStoreId(p.host);
      out.names[storeId] = r.name;
      out.results.push({ storeId, url: p.url, title, brand: s.brand, sku: s.sku, ean: s.ean, imageUrl: s.imageUrl, priceNormal: s.priceNormal, priceOffer: s.priceOffer, priceCard: s.priceCard, stockStatus: s.stockStatus, sellerType: "store" });
    }),
  );
  clearTimeout(timer);
  return out;
}
