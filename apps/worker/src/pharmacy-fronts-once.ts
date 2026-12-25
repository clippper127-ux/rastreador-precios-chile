/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { AHUMADA, bannerImages, chileDate, cruzVerdeBanners, isAllowed, parseCruzVerdeClub, parseRobots, salcobrandBanners, type BannerDeal } from "@rastreador/core";
import { createDb } from "@rastreador/db";
import { readBanner, saveBannerDeals, savePharmacyFront } from "@rastreador/db/pharmacy-finds";
import { saveTraffic } from "@rastreador/db/usage";
import { chromium, type Page } from "playwright-core";
import { env } from "./env";

/*
 * Descuentos publicados en las portadas de Ahumada, Cruz Verde y Salcobrand (`pnpm pharmacies:fronts [farmacia]`). Abre cada portada
 * con Chrome normal, sin disfraces, respeta robots.txt y lee con la IA solo las imágenes nuevas. Si una farmacia no
 * responde, se sigue con las otras. En el registro solo van cantidades (los registros de Actions son públicos).
 */

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Pausa entre imágenes: el límite gratis de la IA es por minuto. */
const GAP_MS = 4_500;
const DOT = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

interface Front {
  urls: string[];
  known?: { url: string; deals: BannerDeal[] }[];
}

async function html(page: Page, url: string): Promise<string> {
  const res = await page.goto(url, { waitUntil: "commit", timeout: 30_000 });
  if (!res?.ok()) throw new Error(`HTTP ${res?.status()}`);
  return res.text();
}

const FRONTS: { id: string; origin: string; paths: string[]; read(page: Page): Promise<Front> }[] = [
  { id: "ahumada", origin: AHUMADA, paths: ["/"], read: async (page) => ({ urls: bannerImages(await html(page, `${AHUMADA}/`), 20) }) },
  { id: "salcobrand", origin: "https://salcobrand.cl", paths: ["/"], read: async (page) => ({ urls: salcobrandBanners(await html(page, "https://salcobrand.cl/")) }) },
  {
    id: "cruzverde",
    origin: "https://www.cruzverde.cl",
    paths: ["/", "/club/"],
    // Las dos páginas se arman en el navegador.
    read: async (page) => {
      const club = "https://www.cruzverde.cl/club/";
      await page.goto(club, { waitUntil: "domcontentloaded", timeout: 30_000 });
      await page.waitForFunction(() => /\d ?%\s+dcto/i.test(document.body.innerText), undefined, { timeout: 20_000 }).catch(() => undefined);
      const deals = parseCruzVerdeClub(await page.evaluate(() => document.body.innerText));
      await page.goto("https://www.cruzverde.cl/", { waitUntil: "domcontentloaded", timeout: 30_000 });
      await page.waitForSelector('a[href*="promo_creative=Banner"] img', { state: "attached", timeout: 20_000 }).catch(() => undefined);
      await wait(2_000);
      const items = await page.evaluate(() => [...document.querySelectorAll<HTMLAnchorElement>('a[href*="promo_creative=Banner"]')].flatMap((a) => [...a.querySelectorAll("img")].map((i) => ({ src: i.currentSrc || i.src, link: a.href }))));
      return { urls: cruzVerdeBanners(items), ...(deals.length && { known: [{ url: club, deals }] }) };
    },
  },
];

async function main() {
  const db = createDb(env.databaseUrl, { max: 2 });
  const browser = await chromium.launch({ channel: "chrome" });
  const today = chileDate();
  let answered = 0;
  try {
    // Tamaño de celular: cada anuncio viene en su versión más chica y con el texto más grande.
    const ctx = await browser.newContext({ locale: "es-CL", timezoneId: "America/Santiago", viewport: { width: 420, height: 900 } });
    const only = process.argv.slice(2);
    for (const f of FRONTS.filter((x) => !only.length || only.includes(x.id))) {
      const page = await ctx.newPage();
      // Al armar la portada no hacen falta las imágenes: se responde un punto (si fallan, Cruz Verde las cambia por otra) y
      // después se piden solo las nuevas.
      let wanted = "";
      await page.route("**/*", (r) => {
        const type = r.request().resourceType();
        if (type === "image" && r.request().url() !== wanted) return r.fulfill({ contentType: "image/gif", body: DOT });
        return type === "media" || type === "font" ? r.abort() : r.continue();
      });
      try {
        const rules = parseRobots(await html(page, `${f.origin}/robots.txt`), env.userAgent);
        if (!f.paths.every((p) => isAllowed(rules, p))) throw new Error("robots.txt no lo permite");
        const front = await f.read(page);
        const todo = await savePharmacyFront(db, f.id, front.urls, front.known);
        // Una página sin imágenes propias: en la portada, las que ya mostró no se vuelven a pedir.
        if (todo.length) await html(page, `${f.origin}/robots.txt`);
        let [read, failed] = [0, 0];
        let last = "";
        for (const url of todo) {
          // Dos fallas: la IA llegó a su límite o el sitio no responde. Queda para la próxima pasada.
          if (failed >= 2) break;
          try {
            // Se carga como imagen dentro de una página: abierta sola, Salcobrand la entrega como descarga.
            wanted = url;
            const [res] = await Promise.all([page.waitForResponse(url, { timeout: 20_000 }), page.evaluate((u) => void (new Image().src = u), url)]);
            if (!res.ok()) throw new Error(`HTTP ${res.status()}`);
            await saveBannerDeals(db, url, await readBanner(db, await res.body(), today));
            read++;
          } catch (err) {
            failed++;
            last = (err as Error).message.split("\n")[0]!.slice(0, 50);
            await saveBannerDeals(db, url, undefined);
          }
          await wait(GAP_MS);
        }
        if (front.urls.length || front.known) answered++;
        console.log(`${f.id}: ${front.urls.length} anuncios, ${front.known?.[0]?.deals.length ?? 0} descuentos en texto, ${read} leídos de ${todo.length} nuevos${last ? ` (falla: ${last})` : ""}`);
      } catch (err) {
        console.log(`${f.id}: no se pudo leer (${(err as Error).message.split("\n")[0]!.slice(0, 100)})`);
      } finally {
        await page.close();
      }
    }
    if (!answered) process.exitCode = 1;
  } finally {
    await browser.close();
    await saveTraffic(db, "farmacias");
    await db.$client.end();
  }
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exitCode = 1;
});
