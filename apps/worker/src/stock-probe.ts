import { HOT_LEVELS, hotScore, parseListingUrl } from "@rastreador/core";
import { createDb, schema } from "@rastreador/db";
import { checkDealStock } from "@rastreador/db/stock-check";
import { desc, eq, sql } from "drizzle-orm";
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
  // Atraso desde que se publica hasta que se avisa: en guardarse, en decidir avisar y en enviarse (minutos).
  const lag = (await db.execute(sql`
    select m.hot, p.channel_id like 'u:%' as cuenta, count(*)::int as n,
      percentile_cont(array[0.5, 0.9]) within group (order by extract(epoch from m.created_at - p.posted_at) / 60) as decidir,
      percentile_cont(array[0.5, 0.9]) within group (order by extract(epoch from m.notified_at - m.created_at) / 60) as enviar,
      percentile_cont(array[0.5, 0.9]) within group (order by extract(epoch from m.notified_at - p.posted_at) / 60) as total
    from deal_matches m join deal_posts p on p.id = m.post_id
    where m.notified_at is not null and m.created_at > now() - interval '5 days' group by 1, 2`)) as unknown as Record<string, unknown>[];
  const mins = (v: unknown) => (v as number[]).map((x) => Math.round(x)).join(" / ");
  for (const l of lag) console.log(`# Atraso (mitad / 90 %, min) destacada=${l.hot} cuenta=${l.cuenta} n=${l.n}: decidir ${mins(l.decidir)} · enviar ${mins(l.enviar)} · total ${mins(l.total)}`);
  // ¿Por qué se decide tarde? Puntaje sin reacciones ni conversación = el que tenía apenas salió.
  const late = await db
    .select({ p: schema.dealPosts, at: schema.dealMatches.createdAt, level: schema.profiles.radarHotLevel, words: schema.profiles.radarHotWords })
    .from(schema.dealMatches)
    .innerJoin(schema.dealPosts, eq(schema.dealPosts.id, schema.dealMatches.postId))
    .innerJoin(schema.profiles, eq(schema.profiles.id, schema.dealMatches.userId))
    .where(sql`${schema.dealMatches.hot} and ${schema.dealMatches.createdAt} > now() - interval '5 days'`);
  const why = new Map<string, number>();
  for (const { p, at, level, words } of late) {
    const min = (at.getTime() - p.postedAt.getTime()) / 60_000;
    const r = hotScore({ text: p.text, prices: p.prices, discountPct: p.discountPct, flags: p.flags, reactions: 0, replies: 0, historicalMin: null, hasLink: true }, words);
    const enough = r.score >= HOT_LEVELS[(level || 2) as 1 | 2 | 3].minScore;
    const stored = (p.createdAt.getTime() - p.postedAt.getTime()) / 60_000;
    count(why, `${min > 30 ? "tarde" : "a tiempo"} · ${enough ? "ya calificaba al salir (la frenó un tope)" : "necesitó reacciones del grupo"} · guardada ${stored > 20 ? "tarde" : "a tiempo"}`);
  }
  print("Motivo del atraso", why);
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
