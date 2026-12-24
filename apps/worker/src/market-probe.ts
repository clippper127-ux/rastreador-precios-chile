import { adapterById, isAllowed, parseFalabellaSearch, parseRobots } from "@rastreador/core";
import { env } from "./env";

/*
 * Diagnóstico: ¿qué supermercados y tiendas dejan buscar desde el servidor? (`pnpm --filter @rastreador/worker market:probe`)
 * Una visita por dirección, con nuestro nombre y respetando robots.txt. Búsqueda genérica.
 */
const get = (u: string) => fetch(u, { headers: { "user-agent": env.userAgent, "accept-language": "es-CL,es;q=0.9", accept: "text/html,application/json;q=0.9" }, signal: AbortSignal.timeout(10_000) });
const Q = "leche%20descremada";
const VTEX = (host: string) => `https://${host}/api/catalog_system/pub/products/search?ft=${Q}&_from=0&_to=9`;
const URLS: [string, string][] = [
  ["Tottus", `https://www.tottus.cl/tottus-cl/buscar?Ntt=${Q}`],
  ["Tottus (search)", `https://www.tottus.cl/tottus-cl/search?Ntt=${Q}`],
  ["Tottus en Falabella", `https://www.falabella.com/falabella-cl/search?Ntt=${Q}&facetSelected=true&f.derived.variant.sellerId=TOTTUS`],
  ["Sodimac", "https://www.sodimac.cl/sodimac-cl/buscar?Ntt=taladro"],
  ["Unimarc", `https://www.unimarc.cl/search?q=${Q}`],
  ["Lider", `https://www.lider.cl/supermercado/search?query=${Q}`],
  ["Lider (nuevo)", `https://super.lider.cl/search?q=${Q}`],
  ["Acuenta", `https://www.acuenta.cl/search?name=${Q}`],
  ["Easy VTEX", VTEX("www.easy.cl")],
  ["Unimarc VTEX", VTEX("www.unimarc.cl")],
  ["Alvi", VTEX("www.alvi.cl")],
  ["Cugat", `https://cugat.cl/search?q=${Q}`],
  ["Cugat (woo)", `https://cugat.cl/wp-json/wc/store/v1/products?search=leche&per_page=5`],
  ["La Oferta", `https://www.laoferta.cl/search/suggest.json?q=leche&resources[type]=product`],
  ["Cruz Verde", "https://www.cruzverde.cl/search?query=panales"],
  ["Salcobrand", "https://salcobrand.cl/search_result?query=panales"],
  ["Ahumada", "https://www.farmaciasahumada.cl/search?q=panales"],
  ["Mayorista 10", `https://www.mayorista10.cl/search?q=${Q}`],
];
await Promise.all(
  URLS.map(async ([name, url]) => {
    const u = new URL(url);
    try {
      const rob = await get(`${u.origin}/robots.txt`).catch(() => undefined);
      const rules = rob?.ok ? parseRobots(await rob.text(), env.userAgent) : { allow: [], disallow: [] };
      if (!isAllowed(rules, u.pathname + u.search)) return console.log(`# ${name}: robots.txt lo prohíbe`);
      const r = await get(url);
      const body = await r.text();
      const fala = parseFalabellaSearch(body);
      const json = r.headers.get("content-type")?.includes("json");
      let items = "";
      if (json) {
        const d = JSON.parse(body) as unknown;
        items = Array.isArray(d) ? `lista de ${d.length}: ${Object.keys((d[0] as object) ?? {}).slice(0, 12).join(",")}` : Object.keys(d as object).slice(0, 8).join(",");
      }
      const next = body.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)?.[1];
      console.log(
        `# ${name}: ${r.status} ${new URL(r.url).hostname}${new URL(r.url).pathname.slice(0, 40)} ${Math.round(body.length / 1024)}KB${/captcha|cf-chl|just a moment|px-captcha/i.test(body) ? " captcha" : ""} precios=${(body.match(/\$\s?\d{1,3}(\.\d{3})+/g) ?? []).length} falabella=${fala.length} next=${next ? Math.round(next.length / 1024) + "KB" : "no"} ${items}`,
      );
      if (next && !fala.length) console.log(`#    claves: ${(next.match(/"(?:price|listPrice|ppumPrice|nameComplete|displayName|products?|availableProducts|itemOffered|brand)":/g) ?? []).slice(0, 400).reduce((m, k) => ((m[k] = (m[k] ?? 0) + 1), m), {} as Record<string, number>) && JSON.stringify([...new Set(next.match(/"[a-zA-Z]*[pP]rice[a-zA-Z]*":/g) ?? [])].slice(0, 14))}`);
    } catch (e) {
      console.log(`# ${name}: error ${((e as { cause?: { code?: string } }).cause?.code ?? (e as Error).message).slice(0, 60)}`);
    }
  }),
);
for (const id of ["jumbo", "santaisabel"]) {
  for (const q of ["leche descremada 1 litro", "arroz grado 1", "papel higienico"]) {
    const r = (await adapterById(id)!.search!(q, { fetch: (u) => get(u) }).catch(() => [])).filter((x) => x.title);
    console.log(`# ${id} «${q}»: ${r.length} · ${r.slice(0, 3).map((x) => `${x.title.slice(0, 40)} $${x.priceOffer ?? x.priceNormal}`).join(" | ")}`);
  }
}
