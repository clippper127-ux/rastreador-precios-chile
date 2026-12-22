import { extractBins } from "@rastreador/core";
import { createDb, schema } from "@rastreador/db";
import { gte, sql } from "drizzle-orm";
import { env } from "./env";

/*
 * Diagnóstico de velocidad y de BIN (`pnpm --filter @rastreador/worker speed:probe`).
 * Los registros son públicos: solo tiempos, regiones y totales; nunca mensajes, grupos ni números.
 */
const APP = process.env.APP_URL ?? "https://rastreador-precios-chile.vercel.app";
const url = new URL(env.databaseUrl!);
console.log(`# BASE región=${url.hostname.match(/[a-z]{2}-[a-z]+-\d/)?.[0] ?? "directa"} puerto=${url.port}`);

const ref = url.username.split(".")[1] ?? url.hostname.match(/^db\.([a-z0-9]+)\./)?.[1];
if (ref) {
  const r = await fetch(`https://${ref}.supabase.co/auth/v1/.well-known/jwks.json`).catch(() => undefined);
  const keys = r?.ok ? ((await r.json()) as { keys?: { alg?: string }[] }).keys ?? [] : [];
  console.log(`# SESIÓN claves asimétricas=${keys.length} ${keys.map((k) => k.alg).join(",")}`);
}

for (const path of ["/login", "/buscar?q=polera%20froens%20oversize", "/buscar?q=iphone%2015%20128gb", "/buscar?q=lavadora%20samsung", "/buscar?q=mochila%20nike", "/estado", "/login", "/estado"]) {
  const t = performance.now();
  const ms = () => Math.round(performance.now() - t);
  try {
    const r = await fetch(APP + path, { redirect: "manual", signal: AbortSignal.timeout(15_000) });
    const first = ms();
    // Los trozos llegan a medida que la página los tiene listos.
    const chunks: string[] = [];
    let body = "";
    try {
      for await (const c of r.body!) {
        body += Buffer.from(c).toString();
        chunks.push(`${ms()}`);
      }
    } catch {
      chunks.push("CORTADA");
    }
    console.log(`# WEB ${path}: ${r.status} primer byte ${first} ms, total ${ms()} ms, trozos ${chunks.slice(0, 3).join(",")}…${chunks.slice(-2).join(",")}, ${r.headers.get("x-vercel-id")?.replace(/-[^:]*$/, "")} ${body.replace(/<[^>]+>/g, " ").match(/\d+\s+productos?\s+en\s+\d+/)?.[0] ?? ""}`);
  } catch (e) {
    console.log(`# WEB ${path}: ${(e as Error).name} a los ${ms()} ms`);
  }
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
  const posts = await db.select({ text: schema.dealPosts.text }).from(schema.dealPosts).where(gte(schema.dealPosts.postedAt, new Date(Date.now() - 30 * 86_400_000)));
  const six = posts.filter((p) => /(?<!\d)[2-6]\d{3}[\s.-]?\d{2}(?![\s.-]?\d)/.test(p.text));
  const named = posts.filter((p) => /\bbin(es)?\b|primeros? (6|seis)|(empiec|empiez|comienc|comienz|inici)\w* (con|por|en)/i.test(p.text));
  console.log(`# BIN mensajes 30 días=${posts.length}, con 6 dígitos=${six.length}, que hablan de BIN=${named.length}, ambas=${named.filter((p) => six.includes(p)).length}, reconocidos=${posts.filter((p) => extractBins(p.text).length).length}`);
  const [stored] = (await db.execute(sql`select count(*)::int total, count(bank)::int con_banco, count(store)::int con_tienda, count(benefit)::int con_beneficio, count(card_type)::int con_tipo, count(card_tier)::int con_categoria, count(*) filter (where store = 'Varsovienne')::int ejemplo, count(*) filter (where last_seen_at > now() - interval '3 days')::int ultimos_3_dias from deal_bins`)) as unknown as Record<string, number>[];
  console.log(`# BIN GUARDADOS ${JSON.stringify(stored)}`);
} finally {
  await db.$client.end();
}
