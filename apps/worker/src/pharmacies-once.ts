/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { CATALOG_PHARMACIES, isAllowed, ldScripts, medicineEntries, parseRobots, productSitemaps, readProductPage, salcobrandPrices, salcobrandPrograms, sitemapLocs, toCLP, withMekiDeal, type CatalogPharmacy, type MedicineOffer } from "@rastreador/core";
import { createDb } from "@rastreador/db";
import { catalogIsFresh, knownBrands, nextCatalogItems, saveCatalogEntries, saveCatalogPrice } from "@rastreador/db/pharmacy-catalog";
import { saveTraffic } from "@rastreador/db/usage";
import { chromium, type BrowserContext } from "playwright-core";
import { env } from "./env";

/*
 * Catálogo de farmacias (`pnpm pharmacies:once <farmacia> [minutos]`): lee el mapa público de productos y el precio de
 * las fichas de remedios, de a una y con pausa. Usa Chrome normal, sin disfraces: si la farmacia bloquea o pide captcha,
 * se detiene. En el registro solo van cantidades (los registros de Actions son públicos).
 */

const GAP_MS = 1_200;
/** Fallas seguidas para concluir que la farmacia no quiere (o no puede) responder. */
const MAX_FAILS = 8;
/** Publicidad y medición: no hacen falta para el precio, y así no se les cuentan visitas falsas. */
const ADS = /doubleclick|google-analytics|googletagmanager|googleadservices|adsrvr|facebook|tiktok|hotjar|adnxs|retargetly|onesignal|igodigital|pingdom|instana|appsflyer|adsmurai|openai|wingify|fpjscdn|\.run\.app/;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
class Gone extends Error {}

interface Reader {
  text(url: string): Promise<string>;
  offer(url: string): Promise<MedicineOffer | undefined>;
}

async function plain(url: string): Promise<string> {
  const res = await fetch(url, { headers: { "user-agent": env.userAgent, "accept-language": "es-CL,es;q=0.9" }, signal: AbortSignal.timeout(30_000) });
  if (res.status === 404 || res.status === 410) throw new Gone();
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

async function reader(p: CatalogPharmacy, ctx: BrowserContext | undefined): Promise<Reader> {
  if (!ctx)
    return {
      text: plain,
      offer: async (url) => {
        const html = await plain(url);
        const offer = readProductPage(p, url, ldScripts(html));
        return offer && withMekiDeal(html, offer);
      },
    };
  const page = await ctx.newPage();
  const raw = async (url: string) => {
    const res = await page.goto(url, { waitUntil: "commit", timeout: 30_000 });
    if (res?.status() === 404 || res?.status() === 410) throw new Gone();
    if (!res?.ok()) throw new Error(`HTTP ${res?.status()}`);
    // Un producto retirado manda a su categoría.
    if (new URL(res.url()).pathname !== new URL(url).pathname) throw new Gone();
    return res.text();
  };
  if (p.read === "html")
    return {
      text: raw,
      offer: async (url) => {
        const html = await raw(url);
        const offer = readProductPage(p, url, ldScripts(html), salcobrandPrices(html));
        return offer && { ...offer, programs: salcobrandPrograms(html) };
      },
    };
  return {
    text: plain,
    offer: async (url) => {
      const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
      if (!res?.ok()) throw new Error(`HTTP ${res?.status()}`);
      const id = url.match(/(\d+)\.html$/)?.[1] ?? "";
      // La ficha se arma en el navegador: se espera la de ESTE producto, no la del anterior.
      const ready = await page
        .waitForFunction((code) => [...document.querySelectorAll('script[type="application/ld+json"]')].some((s) => s.textContent!.includes(`"${code}"`) && s.textContent!.includes('"price"')), id, { timeout: 12_000 })
        .then(() => true)
        .catch(() => false);
      if (!ready) {
        // Abrió bien, pero sin producto: retirado. Si ni siquiera cargó el sitio, es una falla.
        if (await page.locator("app-root *").count()) throw new Gone();
        throw new Error("no cargó");
      }
      // El precio de lista y el de convenio aparecen un poco después; si no aparecen, queda solo el publicado.
      await page.waitForFunction(() => /\$\s?\d/.test(document.querySelector("ml-price-tag-v2")?.textContent ?? ""), undefined, { timeout: 4_000 }).catch(() => undefined);
      const got = await page.evaluate(() => ({
        ld: [...document.querySelectorAll('script[type="application/ld+json"]')].map((s) => s.textContent ?? ""),
        prices: [...(document.querySelector("ml-price-tag-v2")?.querySelectorAll("p") ?? [])].map((e) => e.textContent ?? ""),
      }));
      return readProductPage(p, url, got.ld, got.prices.filter((x) => /^\s*\$\s?[\d.]+\s*$/.test(x)).flatMap((x) => toCLP(x) ?? []));
    },
  };
}

async function main() {
  const p = CATALOG_PHARMACIES.find((x) => x.id === process.argv[2]);
  if (!p) throw new Error(`Farmacia: ${CATALOG_PHARMACIES.map((x) => x.id).join(", ")}`);
  const until = Date.now() + (Number(process.argv[3]) || 25) * 60_000;
  const db = createDb(env.databaseUrl, { max: 2 });
  const browser = p.read === "fetch" ? undefined : await chromium.launch({ channel: "chrome" });
  try {
    const ctx = await browser?.newContext({ locale: "es-CL", timezoneId: "America/Santiago", javaScriptEnabled: p.read === "page" });
    await ctx?.route("**/*", (r) => (ADS.test(new URL(r.request().url()).hostname) || ["image", "media", "font"].includes(r.request().resourceType()) ? r.abort() : r.continue()));
    const read = await reader(p, ctx);
    const rules = parseRobots(await read.text(`https://${p.host}/robots.txt`), env.userAgent);
    const allowed = (url: string) => isAllowed(rules, new URL(url).pathname);

    if (!(await catalogIsFresh(db, p.id))) {
      let found = 0;
      const brands = await knownBrands(db);
      for (const root of p.sitemaps.filter(allowed)) {
        const xml = await read.text(root);
        const maps = productSitemaps(p, xml);
        for (const m of maps.length ? maps.filter(allowed) : [root]) {
          const body = m === root ? xml : await read.text(m);
          const entries = medicineEntries(p, body, brands).filter((e) => allowed(e.url));
          await saveCatalogEntries(db, p.id, entries);
          found += entries.length;
          console.log(`  mapa: ${sitemapLocs(body).length} fichas, ${entries.length} remedios`);
          await wait(500);
        }
      }
      console.log(`${p.name}: ${found} remedios en su mapa`);
    }

    const todo = await nextCatalogItems(db, p.id, 1_500);
    let [ok, gone, failed, row] = [0, 0, 0, 0];
    let last = "";
    for (const url of todo) {
      if (Date.now() > until || row >= MAX_FAILS) break;
      if (!allowed(url)) continue;
      try {
        const offer = await read.offer(url);
        await saveCatalogPrice(db, url, offer);
        if (offer) ok++;
        else gone++;
        row = 0;
      } catch (err) {
        if (err instanceof Gone) {
          gone++;
          row = 0;
          await saveCatalogPrice(db, url, undefined);
        } else {
          failed++;
          row++;
          last = (err as Error).message.split("\n")[0]!.slice(0, 80);
        }
      }
      await wait(GAP_MS);
    }
    console.log(`${p.name}: ${ok} precios, ${gone} sin precio o retirados, ${failed} fallas${last ? ` (última: ${last})` : ""} · le tocaban ${todo.length}`);
    if (row >= MAX_FAILS) {
      console.error(`${p.name} dejó de responder: se detuvo la pasada.`);
      process.exitCode = 1;
    }
  } finally {
    await browser?.close();
    await saveTraffic(db, "farmacias");
    await db.$client.end();
  }
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exitCode = 1;
});
