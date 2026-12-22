import { dealCard, parseListingUrl, solotodoSearch, type SoloTodoOffer } from "@rastreador/core";
import { createDb, schema } from "@rastreador/db";
import { robotsAllow, safeFetch } from "@rastreador/db/sites";
import { checkDealStock } from "@rastreador/db/stock-check";
import { desc, sql } from "drizzle-orm";
import { env } from "./env";

/*
 * Diagnóstico de la revisión de stock (`pnpm --filter @rastreador/worker stock:probe`) sobre ofertas recientes.
 * No avisa a nadie. El repositorio es público y sus registros también: imprime SOLO totales por tienda conocida,
 * nunca títulos, links ni grupos.
 */
const db = createDb(env.databaseUrl, { max: 3 });
const KNOWN = /(falabella|sodimac|tottus|paris|ripley|lider|pcfactory|mercadolibre|hites|lapolar|abcdin|jumbo|easy|meli)\./;
const count = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
const print = (name: string, m: Map<string, number>) => {
  console.log(`# ${name}`);
  for (const [k, v] of [...m].sort((a, b) => b[1] - a[1]).slice(0, 30)) console.log(`#   ${v} ${k}`);
};
const words = (s: string, n: number) =>
  s.replace(/[^\p{L}\p{N}\s.-]/gu, " ").split(/\s+/).filter(Boolean).slice(0, n).join(" ");

try {
  const posts = await db.select().from(schema.dealPosts).where(sql`${schema.dealPosts.postedAt} > now() - interval '5 days'`).orderBy(desc(schema.dealPosts.postedAt)).limit(400);
  // Sitios de ofertas y links cortos: ¿dejan leer la página y trae el link de la tienda o dice que venció?
  const pages = new Map<string, number>();
  const AGG = ["ofertasshark.cl", "ofertitas.cl", "knasta.cl", "meli.la"];
  await Promise.all(
    AGG.map(async (h) => {
      const urls = [...new Set(posts.flatMap((p) => p.links).filter((l) => URL.canParse(l) && new URL(l).hostname.replace(/^www\./, "") === h))];
      pages.set(`${h}: links distintos`, urls.length);
      for (const u of urls.slice(0, 6)) {
        const out = await (async () => {
          if (!(await robotsAllow(new URL(u)))) return "robots.txt no lo permite";
          const res = await fetch(u, { redirect: "manual", signal: AbortSignal.timeout(8_000), headers: { "user-agent": env.userAgent } });
          const to = res.headers.get("location");
          if (to) {
            const t = new URL(to, u);
            return `${res.status} → ${KNOWN.test(t.hostname) ? t.hostname : "otro"} /${t.pathname.split("/")[1]?.replace(/\d+/g, "9").slice(0, 12)} robots=${await robotsAllow(t)}`;
          }
          const html = await res.text();
          const stores = [...new Set([...html.matchAll(/https?:(?:\\?\/){2}([\w.-]+)/g)].map((m) => m[1]!).filter((x) => KNOWN.test(x)))].slice(0, 4);
          return `${res.status} ${html.length > 20_000 ? "larga" : "corta"} tiendas=[${stores}] ficha=${/"@type"\s*:\s*"Product"/.test(html)} disponibilidad=${(html.match(/schema\.org\\?\/(\w*Stock)/) ?? [])[1] ?? "-"} vencida=${/agotad|expirad|vencid|finalizad/i.test(html)} captcha=${/captcha/i.test(html)}`;
        })().catch((e: Error) => `error ${e.name}`);
        count(pages, `${h}: ${out}`);
      }
    }),
  );
  print("Páginas", pages);
  const kinds = new Map<string, number>();
  const results = new Map<string, number>();
  const search = new Map<string, number>();
  const until = Date.now() + 80_000;
  const perStore = new Map<string, number>();
  const jobs: (() => Promise<void>)[] = [];
  for (const p of posts) {
    const url = (p.storeLinks as { url: string }[])[0]?.url ?? p.links[0];
    if (!url || !URL.canParse(url)) {
      count(kinds, "sin link");
      continue;
    }
    const host = new URL(url).hostname;
    const label = KNOWN.test(host) ? host : "otro sitio";
    const parsed = parseListingUrl(url);
    // Forma del link sin nada que identifique el producto: letras → a, números → 9.
    const shape = KNOWN.test(host) && !parsed.ok ? new URL(url).pathname.slice(0, 60).replace(/[a-z]+/gi, "a").replace(/\d+/g, "9").replace(/(a[-_.+%]?){2,}/g, "a…") : "";
    count(kinds, `${label} ${parsed.ok ? "ficha" : parsed.reason} ${shape}`);
    if ((perStore.get(label) ?? 0) >= 6) continue;
    perStore.set(label, (perStore.get(label) ?? 0) + 1);
    jobs.push(async () => {
      const r = await checkDealStock(db, p).catch(() => ({ state: "error" }) as const);
      count(results, `${label}: ${r.state}`);
      if (!parsed.ok || parsed.mode !== "extension") return;
      const id = parsed.url.match(/\d{6,}/g)?.pop() ?? "?";
      const title = dealCard({ text: p.text, previewTitle: p.previewTitle, links: [url] }).title ?? "";
      const slug = decodeURIComponent(new URL(url).pathname).split("/").sort((a, b) => b.length - a.length)[0]!.replace(/\.html$|\d{7,}/g, "").replace(/-/g, " ");
      for (const [name, q] of [["título", title.slice(0, 80)], ["título 4", words(title, 4)], ["link 4", words(slug, 4)], ["código", id]] as const) {
        const o = await solotodoSearch(q, { fetch: (u, i) => safeFetch(u, i) }, 8).catch(() => null);
        const sameId = (x: SoloTodoOffer) => x.url.includes(id);
        count(search, `${parsed.storeId} por ${name}: ${o === null ? "error" : !o.length ? "nada" : o.some((x) => x.url === parsed.url) ? "exacto" : o.some(sameId) ? "mismo código, otro link" : o.some((x) => x.storeId === parsed.storeId) ? "otros de la tienda" : "otras tiendas"}`);
      }
    });
  }
  const runner = async () => {
    for (let j = jobs.shift(); j && Date.now() < until; j = jobs.shift()) await j();
  };
  await Promise.all([runner(), runner(), runner()]);
  print("Links", kinds);
  print("Stock", results);
  print("Búsqueda en SoloTodo", search);
} finally {
  await db.$client.end();
}
