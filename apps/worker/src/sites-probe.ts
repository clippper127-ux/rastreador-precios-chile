import { createDb } from "@rastreador/db";
import { sql } from "drizzle-orm";
import { env } from "./env";

/*
 * Diagnóstico del historial propio y de las señales de Telegram (`pnpm --filter @rastreador/worker sites:probe`).
 * Solo totales calculados en la base: nunca mensajes, links ni grupos (los registros son públicos).
 */
const db = createDb(env.databaseUrl, { max: 1 });
try {
  const one = async (name: string, q: ReturnType<typeof sql>) => {
    const t = performance.now();
    for (const r of (await db.execute(q)) as unknown as Record<string, unknown>[]) console.log(`# ${name} ${JSON.stringify(r)} (${Math.round(performance.now() - t)} ms)`);
  };
  await one("RESCATE", sql`select last_update_id::text as desde from bot_state where id = 'precios_v1'`);
  await one("HISTORIAL", sql`select count(*)::int productos, sum(d)::int precios, count(*) filter (where d >= 2)::int con_2_dias, count(*) filter (where d >= 5)::int con_5_dias, min(f)::text desde from (select key, count(*) d, min(day) f from deal_prices group by key) x`);
  await one("TAMAÑO", sql`select pg_size_pretty(pg_total_relation_size('deal_prices')) historial, pg_size_pretty(pg_database_size(current_database())) base`);
  await one("OFERTAS 24 h", sql`select count(*)::int n, count(title)::int con_nombre, count(price_now)::int con_precio, count(store)::int con_tienda, count(*) filter (where cardinality(price_keys) > 0)::int identificadas,
    count(*) filter (where exists (select 1 from deal_prices d where d.key = any(p.price_keys) and d.day < current_date - 3))::int con_historial from deal_posts p where posted_at > now() - interval '24 hours' and cardinality(links) > 0`);
  await one("SEÑALES 3 h", sql`select c.kind, count(*)::int n, count(*) filter (where views > 0)::int con_vistas, percentile_disc(0.5) within group (order by views) vistas_mitad, max(views) vistas_max, count(*) filter (where forwards > 0)::int reenviadas, max(forwards) reenvios_max,
    percentile_disc(0.9) within group (order by views) vistas_90, percentile_disc(0.95) within group (order by forwards) reenvios_95, count(*) filter (where bad_reactions > 0)::int con_negativas from deal_posts p join deal_channels c on c.id = p.channel_id where posted_at > now() - interval '3 hours' group by 1`);
  await one("¿SON OFERTAS?", sql`with t as (
      select p.price_now as now, p.discount_pct as pct, h.best from deal_posts p join lateral (
        select min(d.price) best, count(distinct d.day) n from deal_prices d where d.key = any(p.price_keys) and d.day < current_date - 3 and d.day > current_date - 365
      ) h on h.n >= 2 where p.posted_at > now() - interval '24 hours' and p.price_now is not null)
    select count(*)::int comparables, count(*) filter (where now < best * 0.99)::int mas_baratas, count(*) filter (where now between best * 0.99 and best * 1.01)::int iguales, count(*) filter (where now > best * 1.01)::int ya_estuvo_mas_barata,
      count(*) filter (where pct >= 40)::int anuncian_40, count(*) filter (where pct >= 40 and now > best * 1.01)::int anuncian_40_y_estuvo_mas_barata from t`);
  await one("FIJADOS", sql`select count(*)::int n from deal_posts where pinned`);
  await one("BIN", sql`select count(*)::int n, sum(group_yes)::int si, sum(group_no)::int no from deal_bins`);
  await one("OFERTAS", sql`select (m.created_at at time zone 'America/Santiago')::date::text dia, count(*)::int n, round(percentile_cont(0.5) within group (order by extract(epoch from m.notified_at - p.posted_at) / 60))::int mitad from deal_matches m join deal_posts p on p.id = m.post_id where m.hot and m.sent_at is not null and m.created_at > now() - interval '4 days' group by 1 order by 1`);
} finally {
  await db.$client.end();
}
