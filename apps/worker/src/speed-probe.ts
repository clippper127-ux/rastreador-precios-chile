import { createDb } from "@rastreador/db";
import { sql } from "drizzle-orm";
import { env } from "./env";

/*
 * Diagnóstico de velocidad y de BIN (`pnpm --filter @rastreador/worker speed:probe`).
 * Los registros son públicos: solo tiempos, regiones y totales; nunca mensajes, grupos ni números.
 * Todo se calcula en la base: bajar los mensajes gasta el tráfico gratis de Supabase (5 GB al mes).
 */
const url = new URL(env.databaseUrl!);
console.log(`# BASE región=${url.hostname.match(/[a-z]{2}-[a-z]+-\d/)?.[0] ?? "directa"} puerto=${url.port}`);

const ref = url.username.split(".")[1] ?? url.hostname.match(/^db\.([a-z0-9]+)\./)?.[1];
if (ref) {
  const r = await fetch(`https://${ref}.supabase.co/auth/v1/.well-known/jwks.json`).catch(() => undefined);
  const keys = r?.ok ? ((await r.json()) as { keys?: { alg?: string }[] }).keys ?? [] : [];
  console.log(`# SESIÓN claves asimétricas=${keys.length} ${keys.map((k) => k.alg).join(",")}`);
}

const db = createDb(env.databaseUrl, { max: 1 });
try {
  const time = async <T>(name: string, f: () => Promise<T>): Promise<T> => {
    const t = performance.now();
    const r = await f();
    console.log(`# SQL ${name}: ${Math.round(performance.now() - t)} ms`);
    return r;
  };
  await db.execute(sql`select 1`);
  await time("ida y vuelta", () => db.execute(sql`select 1`));
  const plan = async (name: string, q: ReturnType<typeof sql>) => {
    const rows = (await db.execute(sql`explain (analyze, format json) ${q}`)) as unknown as { "QUERY PLAN": { "Execution Time": number; "Planning Time": number }[] }[];
    const p = rows[0]!["QUERY PLAN"][0]!;
    console.log(`# SQL ${name}: ejecuta ${Math.round(p["Execution Time"])} ms, planifica ${Math.round(p["Planning Time"])} ms`);
  };
  await plan("cupones 14 días", sql`select * from deal_coupons c join deal_channels ch on ch.id = c.channel_id left join deal_posts p on p.id = c.post_id where c.last_seen_at > now() - interval '14 days' order by c.last_seen_at desc limit 200`);
  await plan("mensajes 7 días", sql`select * from deal_posts p where p.posted_at > now() - interval '7 days' order by p.posted_at desc limit 200`);
  const [n] = (await db.execute(sql`select (select count(*) from deal_posts)::int posts, (select count(*) from deal_coupons)::int coupons, (select count(*) from deal_bins)::int bins, (select count(*) from deal_bins where last_seen_at > now() - interval '30 days')::int bins30`)) as unknown as Record<string, number>[];
  console.log(`# TOTALES ${JSON.stringify(n)}`);
  // Atraso de las ofertas (publicada → avisada) por día.
  const lag = (await db.execute(sql`
    select (m.created_at at time zone 'America/Santiago')::date::text dia, count(*)::int n,
      round(percentile_cont(0.5) within group (order by extract(epoch from m.notified_at - p.posted_at) / 60))::int mitad,
      round(percentile_cont(0.9) within group (order by extract(epoch from m.notified_at - p.posted_at) / 60))::int noventa,
      count(*) filter (where m.notified_at - p.posted_at < interval '15 minutes')::int en_15_min
    from deal_matches m join deal_posts p on p.id = m.post_id
    where m.hot and m.notified_at is not null and m.created_at > now() - interval '6 days' group by 1 order by 1`)) as unknown as Record<string, unknown>[];
  for (const l of lag) console.log(`# ATRASO ${JSON.stringify(l)}`);
  const [stored] = (await db.execute(sql`select count(*)::int total, count(bank)::int con_banco, count(*) filter (where cardinality(stores) > 0)::int con_tienda, count(benefit)::int con_beneficio, count(card_type)::int con_tipo, count(card_tier)::int con_categoria, count(*) filter (where 'Varsovienne' = any(stores))::int ejemplo, count(*) filter (where last_seen_at > now() - interval '3 days')::int ultimos_3_dias from deal_bins`)) as unknown as Record<string, number>[];
  console.log(`# BIN GUARDADOS ${JSON.stringify(stored)}`);
} finally {
  await db.$client.end();
}
