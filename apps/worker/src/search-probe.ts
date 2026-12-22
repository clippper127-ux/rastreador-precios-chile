import { isAllowed, parseListingUrl, parseRobots, tavilySearch } from "@rastreador/core";
import { createDb } from "@rastreador/db";
import { huntProviders } from "@rastreador/db/coupon-hunt";
import { env } from "./env";

/*
 * Diagnóstico del buscador de productos (`pnpm --filter @rastreador/worker search:probe`): qué fuentes devuelven
 * precios al servidor, con búsquedas genéricas (nunca las de los usuarios: los registros son públicos).
 */
const UA = env.userAgent;
const get = (u: string) => fetch(u, { headers: { "user-agent": UA, "accept-language": "es-CL,es;q=0.9" }, signal: AbortSignal.timeout(9_000) });
async function allowed(u: string): Promise<boolean | string> {
  const url = new URL(u);
  try {
    const r = await get(`${url.origin}/robots.txt`);
    return r.ok ? isAllowed(parseRobots(await r.text(), UA), url.pathname + url.search) : `robots ${r.status}`;
  } catch {
    return "sin respuesta";
  }
}
const QUERIES = ["audifonos sony", "freidora de aire", "zapatillas nike hombre", "detergente", "perfume"];

async function falabella() {
  for (const u of [
    "https://www.falabella.com/falabella-cl/search?Ntt=freidora%20de%20aire",
    "https://www.sodimac.cl/sodimac-cl/search?Ntt=taladro",
    "https://www.sodimac.cl/sodimac-cl/buscar?Ntt=taladro",
    "https://www.tottus.cl/tottus-cl/buscar?Ntt=detergente",
    "https://www.tottus.cl/tottus-cl/search?Ntt=detergente",
  ]) {
    const ok = await allowed(u);
    const r = ok === true ? await get(u).catch(() => null) : null;
    const t = r ? await r.text() : "";
    console.log(`# F ${new URL(u).hostname}${new URL(u).pathname} robots=${ok} ${r?.status ?? "-"} ${t.length} next=${t.includes("__NEXT_DATA__")} precios=${(t.match(/"(?:internetPrice|normalPrice|eventPrice|cmrPrice)"/g) ?? []).length} ItemList=${t.includes("ItemList")}`);
  }
}

const HOSTS =
  "easy.cl unimarc.cl corona.cl tricot.cl salcobrand.cl farmaciasahumada.cl casaideas.cl sparta.cl decathlon.cl motorola.cl skechers.cl rosen.cl cic.cl construmart.cl mademsa.cl oster.cl puma.cl bata.cl doite.cl bold.cl preunic.cl maicao.cl dbs.cl blushbar.cl silkperfumes.cl eliteperfumes.cl perfumesaromas.cl microplay.cl weplay.cl zmart.cl todojuegos.cl winpy.cl infosep.cl sipoonline.cl mundopc.cl centralgamer.cl andesgear.cl lippi.cl thomas.cl ursus.cl recorrido.cl superzoo.cl petco.cl clubdeperrosygatos.cl tiendapet.cl buscalibre.cl antartica.cl lafetechocolat.com reifschneider.cl mts.cl macoline.com reifstore.cl aufbau.cl nescafe.cl columbiachile.cl thenorthface.cl converse.cl newbalance.cl reebok.cl hushpuppies.cl merrell.cl cat.cl kliper.cl kayser.cl flores.cl colgram.com cannonhome.cl mashini.cl autoplanet.cl crossmountain.cl".split(" ");
async function store(h: string) {
  const q = "a";
  const tries: [string, string, (t: string) => number][] = [
    ["vtex", `/api/catalog_system/pub/products/search?ft=${q}&_from=0&_to=9`, (t) => (JSON.parse(t) as { items?: unknown }[]).filter((x) => x.items).length],
    ["shopify", `/search/suggest.json?q=${q}&resources[type]=product&resources[limit]=10`, (t) => (JSON.parse(t) as { resources: { results: { products: unknown[] } } }).resources.results.products.length],
    ["woo", `/wp-json/wc/store/v1/products?search=${q}&per_page=10`, (t) => (JSON.parse(t) as { prices?: unknown }[]).filter((x) => x.prices).length],
  ];
  const out: string[] = [];
  for (const [kind, path, n] of tries) {
    try {
      let r = await get(`https://www.${h}${path}`).catch(() => get(`https://${h}${path}`));
      const final = r.url;
      if (r.status === 404 && !final.includes("www.")) r = await get(`https://${h}${path}`);
      const t = await r.text();
      let count = -1;
      try {
        count = n(t);
      } catch {
        /* no es esta plataforma */
      }
      if (count > 0) return console.log(`# S ${h} ${kind} n=${count} robots=${await allowed(r.url)} ${new URL(r.url).origin}`);
      out.push(`${kind}:${r.status}`);
    } catch (e) {
      out.push(`${kind}:${(e as Error).name.slice(0, 12)}`);
    }
  }
  console.log(`# - ${h} ${out.join(" ")}`);
}

const BIG = ["falabella.com", "paris.cl", "ripley.cl", "lider.cl", "sodimac.cl", "tottus.cl", "mercadolibre.cl", "pcfactory.cl", "belsport.cl"];
async function tavily() {
  const db = createDb(env.databaseUrl, { max: 1 });
  try {
    const p = (await huntProviders(db)).find((x) => x.kind === "tavily");
    if (!p) return console.log("# T sin clave de Tavily");
    const only = (async (u: string, init: RequestInit) => fetch(u, { ...init, body: JSON.stringify({ ...(JSON.parse(String(init.body)) as object), include_domains: BIG, max_results: 20 }) })) as typeof fetch;
    for (const q of QUERIES) {
      const t = Date.now();
      const pages = await tavilySearch(p, `${q} precio`, { fetchImpl: only }).catch((e: Error) => (console.log(`# T ${q}: ${e.message.slice(0, 80)}`), []));
      const rows = pages.map((x) => ({ h: new URL(x.url).hostname.replace(/^www\./, ""), ficha: parseListingUrl(x.url).ok, precio: /\$\s?\d{1,3}(\.\d{3})+/.test(x.content ?? "") }));
      console.log(`# T ${q}: ${pages.length} páginas, ${rows.filter((r) => r.ficha).length} fichas, ${rows.filter((r) => r.ficha && r.precio).length} con precio, ${Date.now() - t} ms · ${[...new Set(rows.map((r) => r.h))].join(" ")}`);
    }
  } finally {
    await db.$client.end();
  }
}

await Promise.all([falabella(), tavily(), ...HOSTS.map(store)]);
