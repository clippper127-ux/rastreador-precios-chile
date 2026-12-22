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

for (const path of ["/", "/login", "/cupones", "/radar", "/cupones", "/login"]) {
  const t = performance.now();
  const r = await fetch(APP + path, { redirect: "manual" });
  const first = Math.round(performance.now() - t);
  await r.text();
  console.log(`# WEB ${path}: ${r.status} primer byte ${first} ms, total ${Math.round(performance.now() - t)} ms, región ${r.headers.get("x-vercel-id")?.split("::").slice(0, -1).join("→")}, caché ${r.headers.get("x-vercel-cache")}`);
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
  const count = (re: RegExp) => posts.filter((p) => re.test(p.text)).length;
  console.log(`# BIN otros formatos: con X/*=${count(/(?<!\d)[2-6]\d{3}[\s.-]?\d{2}[\s-]?[xX*•]{2}/)}, 8 dígitos junto a tarjeta=${count(/(tarjeta|visa|master|banco)[^\n]{0,40}(?<!\d)[45]\d{7}(?!\d)/i)}, 4 dígitos junto a tarjeta=${count(/(empie|comien|inici|bin)[^\n]{0,25}(?<!\d)[45]\d{3}(?!\d)/i)}, tarjeta o banco con descuento=${count(/(tarjeta|banco|cmr|tenpo|mach|santander|bci|itau|scotiabank)[\s\S]{0,80}\d{1,2}\s?%|\d{1,2}\s?%[\s\S]{0,80}(tarjeta|banco|cmr|tenpo|mach|santander|bci|itau|scotiabank)/i)}`);
  // Solo la forma: números como 9 y las palabras que no son genéricas como "·".
  const KEEP = new Set("los las el la de del con para por en que y o primeros primer primeras seis 6 digitos digito numeros numero tarjeta tarjetas bin bines banco bancos descuento dcto dto credito debito visa mastercard santander bci itau scotiabank falabella cmr chile estado bice security ripley consorcio internacional varsovienne cupon codigo codigos clave ingresar ingresa ingresen poner pongan usar usen usa compra minimo tope carro pagar pago pagando solo funciona sirve aplica empieza empiezan termina terminan ultimos cualquier otro alguien tiene".split(" "));
  const fold = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const shape = (t: string) => fold(t).replace(/https?:\S+/g, "URL").replace(/\n+/g, " ⏎ ").replace(/\d/g, "9").replace(/[\p{L}]+/gu, (w) => (KEEP.has(w) || w === "url" ? w : "·")).replace(/\s+/g, " ");
  const recent = await db
    .select({ text: schema.dealPosts.text, at: schema.dealPosts.postedAt, kind: schema.dealChannels.kind, channelId: schema.dealPosts.channelId, ext: schema.dealPosts.externalId })
    .from(schema.dealPosts)
    .innerJoin(schema.dealChannels, sql`${schema.dealChannels.id} = ${schema.dealPosts.channelId}`)
    .where(gte(schema.dealPosts.postedAt, new Date(Date.now() - 14 * 86_400_000)));
  const hours = (d: Date) => Math.round((Date.now() - d.getTime()) / 3_600_000);
  const vars = recent.filter((p) => /varso/i.test(p.text));
  console.log(`# EJEMPLO tienda en 14 días=${vars.length}`);
  for (const p of vars.sort((x, y) => y.at.getTime() - x.at.getTime()).slice(0, 14)) {
    console.log(`# EJEMPLO hace ${hours(p.at)} h (${p.kind}): ${shape(p.text).slice(0, 260)}`);
    // Lo que se dijo justo después en el mismo chat, si trae 6 u 8 dígitos sueltos.
    for (const q of recent.filter((q) => q.channelId === p.channelId && q.ext > p.ext && q.ext <= p.ext + 15 && /(?<!\d)\d{4}\s?\d{2}(\d{2})?(?!\d)/.test(q.text)).slice(0, 3)) console.log(`#    +${q.ext - p.ext}: ${shape(q.text).slice(0, 160)}`);
  }
  const talk = recent.filter((p) => /digito|primeros? (n[uú]mero|6|seis)|\bbin(es)?\b/i.test(fold(p.text)));
  console.log(`# DIGITOS mensajes en 14 días=${talk.length}`);
  for (const p of talk.slice(-35)) {
    const t = fold(p.text), i = t.search(/digito|primeros? (numero|6|seis)|\bbin(es)?\b/);
    console.log(`# DIGITOS (${p.kind}): ${shape(t.slice(Math.max(0, i - 70), i + 90))}`);
  }
  // Mensajes que son casi solo un número de 6 dígitos (respuesta a "¿cuál es el BIN?").
  const bare = recent.filter((p) => /^\D{0,25}(?<!\d)[2-6]\d{3}\s?\d{2}(?!\d)\D{0,40}$/.test(p.text.trim()));
  console.log(`# SOLO NÚMERO=${bare.length}: ${bare.slice(-12).map((p) => shape(p.text)).join(" | ")}`);
} finally {
  await db.$client.end();
}
