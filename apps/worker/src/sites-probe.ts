import { dealCard, hotScore } from "@rastreador/core";
import { createDb } from "@rastreador/db";
import { sql } from "drizzle-orm";
import { env } from "./env";

/*
 * Diagnóstico: ofertas a precio ridículo ($1, "1 peso") que no llegaron (`pnpm --filter @rastreador/worker sites:probe`).
 * Solo totales y la FORMA de los mensajes (letras → a): nunca su contenido, links ni grupos (registros públicos).
 */
const db = createDb(env.databaseUrl, { max: 2 });
const KEEP = /televisor(?:es)?|smart ?tv|\btv\b|\bun? pesos?\b|\bpesos?\b|\bluca\b|error|\bclp\b|gratis/gi;
const shape = (t: string) => {
  const kept: string[] = [];
  return t
    .replace(/https?:\/\/\S+/g, "LINK")
    .replace(KEEP, (m) => `\u0001${kept.push(m) - 1}\u0002`)
    .replace(/\p{Lu}+/gu, "A")
    .replace(/\p{Ll}+/gu, "a")
    .replace(/(?<!\u0001|\d)\d{2,}(?!\u0002)/g, (m) => "9".repeat(m.length))
    .replace(/\u0001(\d+)\u0002/g, (_, i: string) => kept[Number(i)]!)
    .slice(0, 260);
};
try {
  const rows = (await db.execute(sql`
    select p.id::text as id, c.kind, p.text, to_json(p.prices) as prices, p.discount_pct, to_json(p.flags) as flags, p.reactions, p.replies, cardinality(p.links) as links, p.photo is not null as photo, p.image_read_at is not null as read,
      p.price_now, extract(epoch from now() - p.posted_at)::int / 3600 as hours, (select count(*)::int from deal_matches m where m.post_id = p.id) as matches, (select count(*)::int from deal_matches m where m.post_id = p.id and m.sent_at is not null) as sent
    from deal_posts p join deal_channels c on c.id = p.channel_id
    where p.posted_at > now() - interval '5 days' and (p.text ~ '\\$ ?[0-9]{1,2}([^0-9.,]|$)' or p.text ~* '\\m(1|un) (peso|luca)' or p.text ~* '\\m[0-9]{1,2} pesos')
    order by p.id desc limit 120`)) as unknown as { id: string; kind: string; text: string; prices: number[]; discount_pct: number | null; flags: string[]; reactions: number; replies: number; links: number; photo: boolean; read: boolean; price_now: number | null; hours: number; matches: number; sent: number }[];
  const tv = rows.filter((r) => /televisor|smart ?tv|\btv\b|\btele\b|pulgadas/i.test(r.text));
  console.log(`# CON PRECIO DE 1 O 2 CIFRAS (5 días): ${rows.length}, de TV: ${tv.length}, avisadas: ${rows.filter((r) => r.sent).length}`);
  for (const r of [...tv.slice(0, 8), ...rows.filter((r) => !tv.includes(r)).slice(0, 8)]) {
    const s = hotScore({ text: r.text, prices: r.prices, discountPct: r.discount_pct, flags: r.flags, reactions: r.reactions, replies: r.replies, hasLink: r.links > 0 });
    console.log(`# ${tv.includes(r) ? "TV" : "otro"} ${r.kind} hace ${r.hours} h · links ${r.links} · precios leídos ${r.prices.length} · ahora=${dealCard({ text: r.text }).now ?? "-"} · dcto ${r.discount_pct} · marcas ${r.flags.join(",")} · puntaje ${s.score} · coincidencias ${r.matches} · enviadas ${r.sent}`);
    console.log(`#     ${JSON.stringify(shape(r.text))}`);
  }
  const [t] = (await db.execute(sql`select count(*)::int as n, count(*) filter (where p.text ~* 'error|corran|corre|vuela|bug')::int as urgentes, count(distinct p.channel_id)::int as fuentes from deal_posts p where p.posted_at > now() - interval '3 days' and p.text ~* '\\m(televisor|televisores|smart ?tv|teles?)\\M'`)) as unknown as Record<string, number>[];
  console.log(`# MENSAJES DE TV 3 días ${JSON.stringify(t)}`);
} finally {
  await db.$client.end();
}
