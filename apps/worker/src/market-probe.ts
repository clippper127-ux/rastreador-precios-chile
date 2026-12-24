import { createSfccAdapter } from "@rastreador/core";
import { env } from "./env";

/*
 * Diagnóstico: formato de Acuenta y Farmacias Ahumada, que permiten buscar (`pnpm --filter @rastreador/worker market:probe`).
 */
const get = (u: string) => fetch(u, { headers: { "user-agent": env.userAgent, "accept-language": "es-CL,es;q=0.9" }, signal: AbortSignal.timeout(12_000) });

const body = await (await get("https://www.acuenta.cl/search?name=leche%20descremada")).text();
// Los datos vienen como texto JSON dentro de otro texto: se quita un nivel de comillas.
const flight = [...body.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)].map((m) => JSON.parse(m[1]!) as string).join("");
console.log(`# Acuenta: ${Math.round(body.length / 1024)}KB, datos ${Math.round(flight.length / 1024)}KB, "price": ${(flight.match(/"price":/g) ?? []).length}, ProductModel: ${(flight.match(/"__typename":"ProductModel"/g) ?? []).length}`);
const i = flight.search(/"price":\d/);
if (i > 0) console.log(`#   ${flight.slice(Math.max(0, i - 1300), i + 1500).replace(/\s+/g, " ")}`);
const j = body.search(/\$\s?\d{1,3}\.\d{3}(?![^<]*despacho)/i);
console.log(`#   html: ${body.slice(Math.max(0, j - 200), j + 100).replace(/\s+/g, " ")}`);

const ahumada = createSfccAdapter({ id: "ahumada", name: "Farmacias Ahumada", domain: "farmaciasahumada.cl", searchUrl: (q: string) => `https://www.farmaciasahumada.cl/search?q=${encodeURIComponent(q)}` } as Parameters<typeof createSfccAdapter>[0]);
for (const q of ["pañales pampers", "bloqueador solar"]) {
  const r = await ahumada.search!(q, { fetch: (u) => get(u) }).catch((e: Error) => e.message);
  console.log(`# Ahumada «${q}»: ${typeof r === "string" ? r : `${r.length} · ${r.slice(0, 5).map((x) => `${x.brand ?? "-"} ${x.title.slice(0, 50)} ${x.priceNormal}/${x.priceOffer}/${x.priceCard} ${x.url.slice(0, 70)}`).join(" | ")}`}`);
}
const html = await (await get("https://www.farmaciasahumada.cl/search?q=panales")).text();
const k = html.search(/class="[^"]*product-tile/);
console.log(`#   ficha: ${html.slice(k, k + 2600).replace(/\s+/g, " ")}`);
