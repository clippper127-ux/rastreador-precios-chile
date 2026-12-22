import { extractBins } from "@rastreador/core";
import { shoppingProvider } from "@rastreador/db/ai-keys";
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
  // Atraso de las ofertas (publicada → avisada) por día.
  const lag = (await db.execute(sql`
    select (m.created_at at time zone 'America/Santiago')::date::text dia, count(*)::int n,
      round(percentile_cont(0.5) within group (order by extract(epoch from m.notified_at - p.posted_at) / 60))::int mitad,
      round(percentile_cont(0.9) within group (order by extract(epoch from m.notified_at - p.posted_at) / 60))::int noventa,
      count(*) filter (where m.notified_at - p.posted_at < interval '15 minutes')::int en_15_min
    from deal_matches m join deal_posts p on p.id = m.post_id
    where m.hot and m.notified_at is not null and m.created_at > now() - interval '6 days' group by 1 order by 1`)) as unknown as Record<string, unknown>[];
  for (const l of lag) console.log(`# ATRASO ${JSON.stringify(l)}`);
  // Ficha de Google → link directo de la tienda (consulta genérica; solo nombres de campos y dominios).
  const [k] = await db.select().from(schema.aiKeys).where(sql`${schema.aiKeys.provider} = 'serpapi'`).limit(1);
  const p = k && (await shoppingProvider(db, k.userId));
  if (p) {
    const get = async (q: Record<string, string>) => (await (await fetch(`${p.url}?${new URLSearchParams({ ...q, api_key: p.key ?? "" })}`, { signal: AbortSignal.timeout(25_000) })).json()) as Record<string, unknown>;
    const list = ((await get({ engine: "google_shopping", q: "audifonos sony wh-ch720n", gl: "cl", hl: "es", google_domain: "google.cl" })).shopping_results ?? []) as Record<string, string>[];
    console.log(`# GOOGLE campos: ${Object.keys(list[0] ?? {}).join(",")}`);
    const token = list[0]?.immersive_product_page_token;
    if (token) {
      const d = await get({ engine: "google_immersive_product", page_token: token, gl: "cl", hl: "es" });
      const pr = d.product_results as { stores?: Record<string, string>[] } | undefined;
      console.log(`# GOOGLE ficha: ${Object.keys(d).join(",")} · ${Object.keys(pr ?? {}).join(",")} · error=${String(d.error ?? "no").slice(0, 80)}`);
      console.log(`# GOOGLE tienda campos: ${Object.keys(pr?.stores?.[0] ?? {}).join(",")}`);
      for (const s of pr?.stores ?? []) console.log(`# GOOGLE tienda: ${s.name} ${s.price} ${s.link && URL.canParse(s.link) ? new URL(s.link).hostname + new URL(s.link).pathname.slice(0, 70) : "sin link"}`);
    }
  }
  const [stored] = (await db.execute(sql`select count(*)::int total, count(bank)::int con_banco, count(store)::int con_tienda, count(benefit)::int con_beneficio, count(card_type)::int con_tipo, count(card_tier)::int con_categoria, count(*) filter (where store = 'Varsovienne')::int ejemplo, count(*) filter (where last_seen_at > now() - interval '3 days')::int ultimos_3_dias from deal_bins`)) as unknown as Record<string, number>[];
  console.log(`# BIN GUARDADOS ${JSON.stringify(stored)}`);
} finally {
  await db.$client.end();
}
