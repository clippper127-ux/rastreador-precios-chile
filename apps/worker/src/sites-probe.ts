import { isAllowed, parseRobots } from "@rastreador/core";
import { createDb } from "@rastreador/db";
import { sql } from "drizzle-orm";
import { env } from "./env";

/*
 * Diagnóstico: ¿los sitios de ofertas que ya conoce el código se dejan leer? (`pnpm --filter @rastreador/worker sites:probe`)
 * Una visita por dirección, con nuestro nombre y respetando robots.txt. Solo estados y totales: nunca mensajes ni grupos.
 */
const SITES = ["ofertitas.cl", "ofertasshark.cl", "bunnymoney.cl", "knasta.cl", "stilo.cl", "descuentosrata.com", "chollometro.cl", "ofertas.cl", "cuponatic.com", "preciosbajos.cl", "solotodo.cl"];
const get = (u: string) => fetch(u, { headers: { "user-agent": env.userAgent, "accept-language": "es-CL" }, signal: AbortSignal.timeout(8_000) });
await Promise.all(
  SITES.map(async (host) => {
    const out: string[] = [];
    try {
      const r = await get(`https://${host}/robots.txt`);
      const rules = r.ok ? parseRobots(await r.text(), env.userAgent) : { allow: [], disallow: [] };
      out.push(`robots ${r.status}`);
      for (const path of ["/", "/feed/", "/rss", "/sitemap.xml", "/wp-json/wp/v2/posts?per_page=1"]) {
        if (!isAllowed(rules, path)) {
          out.push(`${path} prohibido`);
          continue;
        }
        const p = await get(`https://${host}${path}`).catch(() => undefined);
        const body = p ? await p.text() : "";
        out.push(`${path} ${p?.status ?? "sin respuesta"} ${p?.headers.get("content-type")?.split(";")[0] ?? ""} ${Math.round(body.length / 1024)}KB${/__NEXT_DATA__/.test(body) ? " next" : ""}${/application\/ld\+json/.test(body) ? " jsonld" : ""}${/captcha|cf-chl|just a moment/i.test(body) ? " captcha" : ""} precios=${(body.match(/\$\s?\d{1,3}(\.\d{3})+/g) ?? []).length}`);
      }
    } catch (e) {
      out.push(`error ${((e as { cause?: { code?: string } }).cause?.code ?? (e as Error).message).slice(0, 40)}`);
    }
    console.log(`# SITIO ${host}: ${out.join(" · ")}`);
  }),
);
const db = createDb(env.databaseUrl, { max: 1 });
try {
  const one = async (name: string, q: ReturnType<typeof sql>) => {
    for (const r of (await db.execute(q)) as unknown as Record<string, unknown>[]) console.log(`# ${name} ${JSON.stringify(r)}`);
  };
  // Totales calculados en la base (no baja mensajes).
  await one("MENSAJES 7 días", sql`select ch.kind, count(*)::int n, count(*) filter (where p.photo is not null)::int con_foto, count(*) filter (where cardinality(p.links) > 0)::int con_link, count(*) filter (where p.reactions > 0)::int con_reacciones, count(*) filter (where p.replies > 0)::int con_respuestas, count(*) filter (where p.reply_to is not null)::int es_respuesta from deal_posts p join deal_channels ch on ch.id = p.channel_id where p.posted_at > now() - interval '7 days' group by 1`);
  for (const h of SITES) await one("LINKS 14 días", sql`select ${h}::text sitio, count(*)::int n from deal_posts p where p.posted_at > now() - interval '14 days' and array_to_string(p.links, ' ') ilike ${"%" + h + "%"}`);
  await one("TAMAÑO", sql`select pg_size_pretty(pg_database_size(current_database())) base, pg_size_pretty(pg_total_relation_size('deal_posts')) mensajes, (select count(*)::int from deal_posts) n`);
  await one("OFERTAS", sql`select (m.created_at at time zone 'America/Santiago')::date::text dia, count(*)::int n, round(percentile_cont(0.5) within group (order by extract(epoch from m.notified_at - p.posted_at) / 60))::int mitad from deal_matches m join deal_posts p on p.id = m.post_id where m.hot and m.notified_at is not null and m.created_at > now() - interval '4 days' group by 1 order by 1`);
} finally {
  await db.$client.end();
}
