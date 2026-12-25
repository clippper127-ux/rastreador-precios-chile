import { isAllowed, parseRobots } from "@rastreador/core";
import { env } from "./env";

/*
 * Diagnóstico: ¿qué farmacias dejan buscar desde el servidor? (`pnpm --filter @rastreador/worker pharmacy:probe`)
 * Una visita por dirección, con nuestro nombre y respetando robots.txt. Búsqueda genérica (paracetamol).
 */
const get = (u: string) => fetch(u, { headers: { "user-agent": env.userAgent, "accept-language": "es-CL,es;q=0.9", accept: "text/html,application/json;q=0.9" }, signal: AbortSignal.timeout(12_000) });
const Q = "paracetamol";
const HOSTS = [
  "salcobrand.cl", "www.cruzverde.cl", "www.drsimi.cl", "www.farmaciasknop.com", "www.ecofarmacias.cl", "farmex.cl", "www.novasalud.cl", "www.meki.cl", "www.profar.cl",
  "www.farmaciameki.cl", "www.farmaciaselquimico.cl", "www.farmaciasdrahorro.cl", "www.farmazon.cl", "www.lafarmaciadelahorro.cl", "www.redfarma.cl", "farmaciaelquimico.cl", "www.farmacialiga.cl", "www.mercadofarma.cl",
];
/** Buscadores estándar: Shopify, WooCommerce, VTEX, SFCC y página simple. */
const PATHS: [string, string][] = [
  ["shopify", `/search/suggest.json?q=${Q}&resources[type]=product&resources[limit]=5`],
  ["woo", `/wp-json/wc/store/v1/products?search=${Q}&per_page=5`],
  ["vtex", `/api/catalog_system/pub/products/search?ft=${Q}&_from=0&_to=4`],
  ["html", `/search?q=${Q}`],
];
await Promise.all(
  HOSTS.map(async (host) => {
    const out: string[] = [];
    try {
      const rob = await get(`https://${host}/robots.txt`);
      const rules = rob.ok ? parseRobots(await rob.text(), env.userAgent) : { allow: [], disallow: [] };
      out.push(`robots ${rob.status}`);
      for (const [kind, path] of PATHS) {
        if (!isAllowed(rules, path)) {
          out.push(`${kind}: prohibido`);
          continue;
        }
        const r = await get(`https://${host}${path}`).catch(() => undefined);
        const body = r ? await r.text() : "";
        const json = r?.headers.get("content-type")?.includes("json");
        let n = "";
        if (json && r?.ok) {
          const d = JSON.parse(body) as unknown;
          const list = Array.isArray(d) ? d : ((d as { resources?: { results?: { products?: unknown[] } } }).resources?.results?.products ?? []);
          n = `${list.length} productos: ${JSON.stringify(list[0] ?? {}).slice(0, 160)}`;
        } else n = `${Math.round(body.length / 1024)}KB precios=${(body.match(/\$\s?\d{1,3}(\.\d{3})+/g) ?? []).length}${/just a moment|cf-chl/i.test(body) ? " captcha" : ""}`;
        out.push(`${kind}: ${r?.status ?? "sin respuesta"} ${n}`);
        await new Promise((f) => setTimeout(f, 800));
      }
    } catch (e) {
      out.push(`error ${((e as { cause?: { code?: string } }).cause?.code ?? (e as Error).message).slice(0, 50)}`);
    }
    console.log(`# ${host}: ${out.join(" · ")}`);
  }),
);
// Comparadores y datos oficiales.
for (const url of ["https://www.tufarmacia.gob.cl/", "https://tufarmacia.gob.cl/robots.txt", "https://midas.minsal.cl/farmacia_v2/WS/getLocalesTurnos.php", "https://farmanet.minsal.cl/", "https://www.cenabast.cl/robots.txt", "https://www.kairosweb.com/robots.txt"]) {
  const r = await get(url).catch((e: Error) => e);
  if (r instanceof Error) {
    console.log(`# ${url}: error ${((r as { cause?: { code?: string } }).cause?.code ?? r.message).slice(0, 50)}`);
    continue;
  }
  const body = await r.text();
  console.log(`# ${url}: ${r.status} → ${r.url.slice(0, 70)} ${Math.round(body.length / 1024)}KB ${body.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 220)}`);
}
