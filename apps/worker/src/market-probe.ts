import { isAllowed, parseRobots } from "@rastreador/core";
import { env } from "./env";

/*
 * Diagnóstico: formato de los buscadores que se dejan leer (`pnpm --filter @rastreador/worker market:probe`).
 * Pocas visitas, con nuestro nombre y respetando robots.txt. Búsquedas genéricas de productos públicos.
 */
const get = (u: string) => fetch(u, { headers: { "user-agent": env.userAgent, "accept-language": "es-CL,es;q=0.9", accept: "text/html,application/json;q=0.9" }, signal: AbortSignal.timeout(12_000) });
async function page(url: string): Promise<string> {
  const u = new URL(url);
  const rob = await get(`${u.origin}/robots.txt`);
  const text = await rob.text();
  const ok = isAllowed(rob.ok ? parseRobots(text, env.userAgent) : { allow: [], disallow: [] }, u.pathname + u.search);
  console.log(`# ${u.hostname}${u.pathname}: robots ${rob.status} permitido=${ok} · reglas con search: ${text.split("\n").filter((l) => /search|buscar|\?/i.test(l)).slice(0, 8).join(" ; ").slice(0, 300)}`);
  if (!ok) return "";
  const r = await get(url);
  const body = await r.text();
  console.log(`#   ${r.status} → ${r.url.slice(0, 90)} ${Math.round(body.length / 1024)}KB`);
  return body;
}
const show = (name: string, v: unknown) => console.log(`#   ${name}: ${JSON.stringify(v)?.slice(0, 1500)}`);

for (const q of ["leche%20descremada", "parlante%20jbl"]) {
  const body = await page(`https://www.lider.cl/search?q=${q}`);
  const next = body.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)?.[1];
  if (!next) continue;
  const data = JSON.parse(next) as { props?: { pageProps?: { initialData?: { searchResult?: { itemStacks?: { title?: string; items?: Record<string, unknown>[] }[] } } } } };
  const stacks = data.props?.pageProps?.initialData?.searchResult?.itemStacks ?? [];
  console.log(`#   pilas: ${stacks.map((s) => `${s.title?.slice(0, 30)}=${s.items?.length}`).join(" | ")}`);
  const it = stacks[0]?.items?.find((x) => x.name);
  if (it && q.startsWith("leche")) {
    console.log(`#   campos: ${Object.keys(it).join(",").slice(0, 900)}`);
    for (const k of ["name", "brand", "canonicalUrl", "usItemId", "price", "priceInfo", "availabilityStatusV2", "imageInfo", "sellerName", "sellerType", "image", "isOutOfStock", "__typename"]) show(k, it[k]);
  }
  for (const x of (stacks[0]?.items ?? []).filter((x) => x.name).slice(0, 6)) console.log(`#   ${String(x.name).slice(0, 60)} | ${JSON.stringify((x.priceInfo as Record<string, unknown>)?.linePrice)} | antes ${JSON.stringify((x.priceInfo as Record<string, unknown>)?.wasPrice)} | ${String(x.sellerName)}`);
}
for (const url of ["https://www.acuenta.cl/search?name=leche%20descremada", "https://www.farmaciasahumada.cl/search?q=panales"]) {
  const body = await page(url);
  if (!body) continue;
  const scripts = [...body.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)].filter((m) => m[2]!.length > 3000);
  console.log(`#   scripts grandes: ${scripts.map((m) => `${m[1]!.slice(0, 50)} ${Math.round(m[2]!.length / 1024)}KB ${m[2]!.slice(0, 40).replace(/\s+/g, " ")}`).join(" || ").slice(0, 700)}`);
  const i = body.search(/\$\s?\d{1,3}\.\d{3}/);
  console.log(`#   cerca del primer precio: ${body.slice(Math.max(0, i - 900), i + 150).replace(/\s+/g, " ")}`);
  const j = body.search(/"price"\s*:/);
  if (j > 0) console.log(`#   json con precio: ${body.slice(Math.max(0, j - 700), j + 400).replace(/\s+/g, " ")}`);
}
