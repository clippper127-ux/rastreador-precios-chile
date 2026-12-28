/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { CATALOG_PHARMACIES, isAllowed, ldScripts, medicineEntries, parseRobots, productSitemaps, readProductPage, salcobrandPrices } from "@rastreador/core";
import { chromium, type Browser } from "playwright-core";

/*
 * Prueba de Obscura contra Chrome (`pnpm browser:probe <carpeta de obscura>`): las mismas páginas con los dos, de a una
 * y con pausa. Obscura va SIN `--stealth`, respetando robots.txt y diciendo quién es. No usa la base ni claves.
 */

const run = promisify(execFile);
const UA = "RastreadorPreciosPersonal/0.1 (uso personal; seguimiento de precios)";
const BIN = `${process.argv[2] ?? "."}/obscura`;
const PER_PHARMACY = 8;
const GAP_MS = 1_500;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Read {
  title: string;
  url: string;
  ld: string[];
  /** Precios a la vista en la página. */
  prices: number;
  chars: number;
  /** Bloque de precio de Salcobrand. */
  box: string;
}
/** Se evalúa igual en los dos navegadores. */
const EVAL = `(() => { const t = document.body ? (document.body.innerText || document.body.textContent || "") : ""; const b = document.querySelector("#product-price"); return JSON.stringify({ title: document.title, url: location.href, ld: [...document.querySelectorAll('script[type="application/ld+json"]')].map((s) => s.textContent || ""), prices: (t.match(/\\$\\s?\\d{1,3}(\\.\\d{3})+/g) || []).length, chars: t.length, box: b ? b.outerHTML.slice(0, 3000) : "" }); })()`;

const parse = (s: string): Read => {
  const once: unknown = JSON.parse(s);
  return (typeof once === "string" ? JSON.parse(once) : once) as Read;
};

/** Sin `--selector`: junto con `--eval` devuelve el HTML. Espera solo hasta que la página se calma (máx. 5 s). */
async function withObscura(url: string): Promise<Read> {
  const args = ["fetch", url, "--obey-robots", "--user-agent", UA, "--quiet", "--timeout", "30", "--eval", EVAL];
  const { stdout } = await run(BIN, args, { timeout: 60_000, maxBuffer: 20_000_000 });
  return parse(stdout.trim().split("\n").at(-1)!);
}

async function withChrome(browser: Browser, url: string, selector?: string): Promise<Read> {
  const page = await browser.newPage({ locale: "es-CL" });
  try {
    const res = await page.goto(url, { waitUntil: "load", timeout: 30_000 });
    if (selector) await page.waitForSelector(selector, { state: "attached", timeout: 10_000 }).catch(() => undefined);
    else await wait(3_000);
    const r = parse(await page.evaluate<string>(EVAL));
    return res?.ok() ? r : { ...r, title: `HTTP ${res?.status()} ${r.title}` };
  } finally {
    await page.close();
  }
}

async function timed<T>(f: () => Promise<T>): Promise<{ ms: number; value?: T; error?: string }> {
  const t = Date.now();
  try {
    return { value: await f(), ms: Date.now() - t };
  } catch (err) {
    const e = err as Error & { stderr?: string };
    return { error: (e.stderr?.trim().split("\n").at(-1) || e.message.split("\n")[0]!).slice(0, 160), ms: Date.now() - t };
  }
}

/** Texto crudo (robots.txt, mapas) con Chrome, como lo hace hoy la tarea de farmacias. */
async function text(browser: Browser, url: string): Promise<string> {
  const page = await browser.newPage();
  try {
    const res = await page.goto(url, { waitUntil: "commit", timeout: 30_000 });
    if (!res?.ok()) throw new Error(`HTTP ${res?.status()}`);
    return await res.text();
  } finally {
    await page.close();
  }
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;

async function pharmacies(browser: Browser) {
  for (const p of CATALOG_PHARMACIES) {
    try {
      const rules = parseRobots(await text(browser, `https://${p.host}/robots.txt`), UA);
      const ok = (u: string) => isAllowed(rules, new URL(u).pathname);
      const root = p.sitemaps.find(ok);
      if (!root) continue;
      const xml = await text(browser, root);
      const map = productSitemaps(p, xml).find(ok);
      const all = medicineEntries(p, map ? await text(browser, map) : xml).map((e) => e.url).filter(ok);
      const urls = Array.from({ length: Math.min(PER_PHARMACY, all.length) }, (_, i) => all[Math.floor((i * all.length) / PER_PHARMACY)]!);
      const ld = 'script[type="application/ld+json"]';
      const price = (url: string, r?: Read) => r && readProductPage(p, url, r.ld, r.box ? salcobrandPrices(r.box) : [])?.priceNormal;
      const [tc, to]: [number[], number[]] = [[], []];
      let [chrome, obscura, same] = [0, 0, 0];
      const errors = new Set<string>();
      for (const url of urls) {
        const c = await timed(() => withChrome(browser, url, ld));
        await wait(GAP_MS);
        const o = await timed(() => withObscura(url));
        await wait(GAP_MS);
        const [a, b] = [price(url, c.value), price(url, o.value)];
        if (a) chrome++;
        if (b) obscura++;
        if (a && a === b) same++;
        tc.push(c.ms);
        to.push(o.ms);
        if (!b) errors.add(o.error ?? `"${o.value?.title.slice(0, 50)}", ${o.value?.chars} letras, ${o.value?.ld.length} datos`);
      }
      console.log(`${p.name}: ${urls.length} fichas · con precio: Chrome ${chrome}, Obscura ${obscura}, iguales ${same} · mediana: Chrome ${median(tc)} ms, Obscura ${median(to)} ms`);
      for (const e of [...errors].slice(0, 3)) console.log(`   Obscura sin precio: ${e}`);
      const first = await timed(async () => (await fetch(urls[0]!, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(20_000) })).text());
      console.log(`   sin navegador: ${first.error ?? `${ldScripts(first.value!).length} datos en ${first.ms} ms`}`);
    } catch (err) {
      console.log(`${p.name}: ${(err as Error).message.split("\n")[0]}`);
    }
  }
}

/** Tiendas que hoy dependen de la extensión. Una sola visita por navegador: si dicen que no, es no. */
const STORES = [
  ["Belsport", "https://www.belsport.cl/search?text=vans"],
  ["Tottus", "https://www.tottus.cl/tottus-cl/buscar?Ntt=detergente"],
  ["Sodimac", "https://www.sodimac.cl/sodimac-cl/search?Ntt=taladro"],
] as const;

async function stores(browser: Browser) {
  for (const [name, url] of STORES) {
    const u = new URL(url);
    const robots = await timed(() => text(browser, `${u.origin}/robots.txt`));
    if (!robots.value) {
      console.log(`${name}: no dejó leer robots.txt (${robots.error}); no se abre`);
      continue;
    }
    if (!isAllowed(parseRobots(robots.value, UA), u.pathname + u.search)) {
      console.log(`${name}: su robots.txt no permite el buscador; no se abre`);
      continue;
    }
    for (const [who, f] of [["Chrome", () => withChrome(browser, url)], ["Obscura", () => withObscura(url)]] as const) {
      const r = await timed(f);
      console.log(`${name} · ${who}: ${r.error ?? `${r.value!.prices} precios, ${r.value!.chars} letras, "${r.value!.title.slice(0, 60)}"`} · ${r.ms} ms`);
      await wait(GAP_MS);
    }
    const raw = await timed(async () => {
      const res = await fetch(url, { headers: { "user-agent": UA, "accept-language": "es-CL,es;q=0.9" }, signal: AbortSignal.timeout(20_000) });
      return `HTTP ${res.status}, ${((await res.text()).match(/\$\s?\d{1,3}(\.\d{3})+/g) ?? []).length} precios`;
    });
    console.log(`${name} · sin navegador: ${raw.error ?? raw.value} · ${raw.ms} ms`);
  }
}

/** Obscura encendido todo el rato (`serve`), con la misma espera que Chrome: la comparación justa de velocidad. */
async function served(browser: Browser) {
  const server = spawn(BIN, ["serve", "--port", "9333", "--user-agent", UA, "--quiet"], { stdio: "ignore" });
  try {
    await wait(2_000);
    const obscura = await chromium.connectOverCDP("http://127.0.0.1:9333");
    const ctx = { Chrome: await browser.newContext({ locale: "es-CL" }), Obscura: obscura.contexts()[0] ?? (await obscura.newContext()) };
    console.log(`Obscura encendido dice ser: ${await (await ctx.Obscura.newPage()).evaluate(() => navigator.userAgent)}`);
    for (const p of CATALOG_PHARMACIES) {
      const rules = parseRobots(await text(browser, `https://${p.host}/robots.txt`), UA);
      const ok = (u: string) => isAllowed(rules, new URL(u).pathname);
      const root = p.sitemaps.find(ok);
      if (!root) continue;
      const xml = await text(browser, root);
      const map = productSitemaps(p, xml).find(ok);
      const all = medicineEntries(p, map ? await text(browser, map) : xml).map((e) => e.url).filter(ok);
      const urls = Array.from({ length: Math.min(10, all.length) }, (_, i) => all[Math.floor(((i + 0.5) * all.length) / 10)]!);
      const got: Record<string, (number | undefined)[]> = {};
      for (const [who, c] of Object.entries(ctx)) {
        const page = await c.newPage();
        const ms: number[] = [];
        const errors = new Set<string>();
        for (const url of urls) {
          const r = await timed(async () => {
            const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
            if (!res?.ok()) throw new Error(`HTTP ${res?.status()}`);
            const id = url.match(/(\d+)\.html$/)?.[1] ?? "Product";
            await page.waitForFunction((x) => [...document.querySelectorAll('script[type="application/ld+json"]')].some((s) => s.textContent!.includes(x) && s.textContent!.includes('"price"')), id, { timeout: 12_000 });
            const read = parse(await page.evaluate<string>(EVAL));
            return readProductPage(p, url, read.ld, read.box ? salcobrandPrices(read.box) : [])?.priceNormal;
          });
          (got[who] ??= []).push(r.value);
          ms.push(r.ms);
          if (r.error) errors.add(r.error);
          await wait(1_200);
        }
        console.log(`Encendido · ${p.name} · ${who}: ${got[who]!.filter(Boolean).length}/${urls.length} con precio · mediana ${median(ms)} ms${errors.size ? ` · ${[...errors].slice(0, 2).join(" | ")}` : ""}`);
        await page.close();
      }
      console.log(`   iguales: ${got.Chrome!.filter((x, i) => x && x === got.Obscura![i]).length}`);
    }
  } finally {
    server.kill();
  }
}

/** ¿Belsport se puede leer completo con Chrome? Mapa del sitio y lo que muestra su buscador. */
async function belsport(browser: Browser) {
  const origin = "https://www.belsport.cl";
  const robots = await text(browser, `${origin}/robots.txt`);
  console.log(`Belsport · mapas: ${robots.match(/^sitemap:.*$/gim)?.join(" ") ?? "ninguno en robots.txt"}`);
  const page = await browser.newPage({ locale: "es-CL" });
  await page.goto(`${origin}/search?text=vans%20old%20skool`, { waitUntil: "load", timeout: 30_000 });
  for (let i = 0; i < 4; i++) {
    await wait(2_500);
    const s = await page.evaluate(() => ({
      products: new Set([...document.querySelectorAll<HTMLAnchorElement>('a[href*="/p/"]')].map((a) => a.pathname)).size,
      prices: (document.body.innerText.match(/\$\s?\d{1,3}(\.\d{3})+/g) ?? []).length,
      text: document.body.innerText.replace(/\s+/g, " ").slice(0, 160),
    }));
    console.log(`Belsport · a los ${(i + 1) * 2.5} s: ${s.products} productos, ${s.prices} precios · ${s.text}`);
  }
  await page.close();
}

const browser = await chromium.launch({ channel: "chrome" });
try {
  if (process.argv[3] === "completa") await Promise.all([pharmacies(browser), stores(browser)]);
  for (const f of [served, belsport]) await f(browser).catch((err) => console.log(`Falló: ${(err as Error).message.split("\n")[0]}`));
} finally {
  await browser.close();
}
process.exit(0);
