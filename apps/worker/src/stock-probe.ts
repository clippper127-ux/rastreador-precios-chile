import { parseListingUrl } from "@rastreador/core";
import { createDb, schema } from "@rastreador/db";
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
try {
  const posts = await db.select().from(schema.dealPosts).where(sql`${schema.dealPosts.postedAt} > now() - interval '5 days'`).orderBy(desc(schema.dealPosts.postedAt)).limit(400);
  const kinds = new Map<string, number>();
  const results = new Map<string, number>();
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
      count(results, `${label}: ${r.state}${"via" in r && r.via ? ` (${r.via})` : ""}`);
    });
  }
  const runner = async () => {
    for (let j = jobs.shift(); j && Date.now() < until; j = jobs.shift()) await j();
  };
  await Promise.all([runner(), runner(), runner()]);
  print("Links", kinds);
  print("Stock", results);
  // Sin links no sale a internet: solo mira las respuestas del grupo (en paralelo, limitado por las conexiones).
  const said = (await Promise.all(posts.map((p) => checkDealStock(db, { ...p, links: [], storeLinks: [] })))).filter((r) => r.state === "out").length;
  console.log(`#   ${said} de ${posts.length} ofertas marcadas agotadas por el grupo`);
} finally {
  await db.$client.end();
}
