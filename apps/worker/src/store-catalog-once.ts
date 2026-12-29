/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { CATALOG_STORES, isAllowed, parseRobots, readTile, type CatalogTile } from "@rastreador/core";
import { createDb } from "@rastreador/db";
import { deliverPendingAlerts } from "@rastreador/db/alerts";
import { markCatalog, refreshFromCatalog, saveStoreItems } from "@rastreador/db/store-catalog";
import { saveTraffic } from "@rastreador/db/usage";
import { chromium, type Page } from "playwright-core";
import { env } from "./env";

/*
 * Catálogo de tiendas que no dejan buscar en el momento (`pnpm stores:catalog <tienda>`): recorre su listado público,
 * de a una página y con pausa, con Chrome normal y diciendo quiénes somos. Si la tienda deja de responder, se detiene.
 */

const GAP_MS = 2_000;
const MAX_PAGES = 90;
const MAX_FAILS = 3;
const ADS = /doubleclick|google-analytics|googletagmanager|googleadservices|facebook|tiktok|hotjar|adnxs|onesignal|clarity/;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Las tarjetas de la página: se sube desde cada link hasta el recuadro que muestra el precio. */
async function tiles(page: Page, url: string): Promise<CatalogTile[]> {
  const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
  if (!res?.ok()) throw new Error(`HTTP ${res?.status()}`);
  await page.waitForFunction(() => /^\$\s?\d[\d.]*$/m.test((document.querySelector('a[href*="/p/"]')?.closest("[class*=product]") as HTMLElement | null)?.innerText ?? ""), undefined, { timeout: 15_000 });
  await wait(500);
  return page.evaluate(() => {
    const out = new Map<string, { href: string; text: string; image?: string; alt?: string }>();
    for (const a of document.querySelectorAll<HTMLAnchorElement>('a[href*="/p/"]')) {
      if (out.has(a.pathname)) continue;
      let el: HTMLElement | null = a;
      for (let i = 0; i < 8 && el && !/^\$\s?\d/m.test(el.innerText); i++) el = el.parentElement;
      if (!el || el.innerText.length > 600) continue;
      const img = el.querySelector("img");
      out.set(a.pathname, { href: a.href, text: el.innerText, image: img?.src, alt: img?.alt });
    }
    return [...out.values()];
  });
}

async function main() {
  const s = CATALOG_STORES.find((x) => x.id === process.argv[2]);
  if (!s) throw new Error(`Tienda: ${CATALOG_STORES.map((x) => x.id).join(", ")}`);
  const db = createDb(env.databaseUrl, { max: 2 });
  const browser = await chromium.launch({ channel: "chrome" });
  let problem: string | null = "Se detuvo antes de terminar";
  try {
    const robots = await fetch(`${s.origin}/robots.txt`, { headers: { "user-agent": env.userAgent }, signal: AbortSignal.timeout(20_000) });
    if (!robots.ok) throw new Error(`robots.txt: HTTP ${robots.status}`);
    const rules = parseRobots(await robots.text(), env.userAgent);
    const ctx = await browser.newContext({ locale: "es-CL", timezoneId: "America/Santiago", userAgent: env.userAgent });
    // Sin fotos ni publicidad: es más liviano para la tienda y no le suma visitas a sus mediciones.
    await ctx.route("**/*", (r) => (ADS.test(new URL(r.request().url()).hostname) || ["image", "media", "font"].includes(r.request().resourceType()) ? r.abort() : r.continue()));
    const page = await ctx.newPage();
    const seen = new Set<string>();
    let [fails, unread, last] = [0, 0, ""];
    for (let n = 0; n < MAX_PAGES && fails < MAX_FAILS; n++) {
      const u = new URL(s.page(n));
      if (!isAllowed(rules, u.pathname + u.search)) throw new Error("su robots.txt no permite el listado");
      try {
        const found = await tiles(page, u.href);
        const items = found.flatMap((x) => readTile(s, x) ?? []);
        unread += found.length - items.length;
        const fresh = items.filter((i) => !seen.has(i.url));
        fails = 0;
        // Después de la última página se repite la anterior o no viene nada.
        if (!fresh.length) break;
        await saveStoreItems(db, fresh);
        for (const i of fresh) seen.add(i.url);
        if (!(await page.locator(`a[href$="currentPage=${n + 1}"]`).count())) break;
      } catch (err) {
        fails++;
        last = (err as Error).message.split("\n")[0]!.slice(0, 80);
        console.log(`  página ${n + 1}: ${last}`);
      }
      await wait(GAP_MS);
    }
    console.log(`${s.name}: ${seen.size} productos guardados, ${unread} sin precio legible`);
    problem = fails >= MAX_FAILS ? last : seen.size ? null : "La página no trae productos";
    if (problem) process.exitCode = 1;
    // Con una lectura a medias no se puede decir qué falta: solo se actualiza lo seguido si terminó bien.
    else {
      const f = await refreshFromCatalog(db, s.id);
      console.log(`  seguidos: ${f.updated} actualizados, ${f.changed} con cambio, ${f.missing} que ya no están`);
      // Si algo bajó, el aviso sale ahora y no en la próxima pasada general.
      if (f.changed) await deliverPendingAlerts(db, { appUrl: env.appUrl, telegramToken: env.telegramToken, resendApiKey: env.resendApiKey, resendFrom: env.resendFrom });
    }
  } catch (err) {
    problem = (err as Error).message;
    throw err;
  } finally {
    await browser.close();
    // Queda en "Estado del sistema", con su explicación.
    await markCatalog(db, s.id, problem);
    await saveTraffic(db, "catalogos");
    await db.$client.end();
  }
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exitCode = 1;
});
