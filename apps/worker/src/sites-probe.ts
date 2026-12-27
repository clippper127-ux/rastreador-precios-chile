import { dealCard, dealId, HOT_LEVELS, historyEntries, hotScore, isGeneric } from "@rastreador/core";
import { createDb } from "@rastreador/db";
import { cheaperElsewhere } from "@rastreador/db/market";
import { ownHistory } from "@rastreador/db/prices";
import { sql } from "drizzle-orm";
import { env } from "./env";

/*
 * Diagnóstico del filtro de ofertas (`pnpm --filter @rastreador/worker sites:probe`): de las destacadas que ya se
 * mandaron, cuántas frenaría hoy. Solo totales: nunca mensajes, links ni grupos (los registros son públicos).
 */
const db = createDb(env.databaseUrl, { max: 2 });
try {
  const rows = (await db.execute(sql`
    select p.id::text as id, p.text, p.preview_title, array_to_string(p.links, ' ') as links, p.prices[1] as p1, to_json(p.prices) as prices, p.discount_pct, to_json(p.flags) as flags, p.reactions, p.replies,
      to_json(p.price_keys) as keys, max(m.vote) as vote from deal_matches m join deal_posts p on p.id = m.post_id
    where m.hot and m.sent_at > now() - interval '8 days' group by p.id order by p.id desc limit 80`)) as unknown as {
    id: string; text: string; preview_title: string | null; links: string; prices: number[]; discount_pct: number | null; flags: string[]; reactions: number; replies: number; keys: number[]; vote: number | null;
  }[];
  const history = await ownHistory(db, rows.map((r) => ({ id: Number(r.id), priceKeys: r.keys.map(Number) })));
  const n = { enviadas: rows.length, genericas: 0, genericas_frenadas: 0, con_marca_bajo_umbral: 0, mas_baratas_en_otra: 0, revisadas_en_tiendas: 0, voto_bueno_frenado: 0, voto_malo_frenado: 0, votos_malos: 0 };
  /** Precio → [cuántas, 👍, 👎]. */
  const gen: Record<string, number[]> = {};
  const until = Date.now() + 60_000;
  for (const r of rows) {
    const generic = isGeneric(r.text);
    const score = hotScore({ text: r.text, prices: r.prices, discountPct: r.discount_pct, flags: r.flags, reactions: r.reactions, replies: r.replies, hasLink: true, known: historyEntries(history.get(Number(r.id))) }).score;
    let stop = false;
    if (generic) {
      n.genericas++;
      const p = Math.min(...r.prices);
      const k = p < 5000 ? "<5 mil" : p < 15000 ? "5-15 mil" : p < 30000 ? "15-30 mil" : "30 mil o más";
      gen[k] = [(gen[k]?.[0] ?? 0) + 1, (gen[k]?.[1] ?? 0) + (r.vote === 1 ? 1 : 0), (gen[k]?.[2] ?? 0) + (r.vote === -1 ? 1 : 0)];
    }
    if (score < HOT_LEVELS[2].minScore) {
      if (generic) {
        n.genericas_frenadas++;
        stop = true;
      } else n.con_marca_bajo_umbral++;
    }
    const links = r.links ? r.links.split(" ") : [];
    const title = dealCard({ text: r.text, previewTitle: r.preview_title, links }).title;
    const price = dealId({ text: r.text, previewTitle: r.preview_title, storeLinks: [], links, prices: r.prices }).price;
    if (!stop && title && price && n.revisadas_en_tiendas < 18 && Date.now() < until) {
      n.revisadas_en_tiendas++;
      const other = await cheaperElsewhere(db, { title, price }).catch(() => undefined);
      if (other) {
        n.mas_baratas_en_otra++;
        stop = true;
      }
      await new Promise((f) => setTimeout(f, 2_000));
    }
    if (r.vote === -1) n.votos_malos++;
    if (stop && r.vote === 1) n.voto_bueno_frenado++;
    if (stop && r.vote === -1) n.voto_malo_frenado++;
  }
  console.log(`# GENERICAS por precio [total, 👍, 👎] ${JSON.stringify(gen)}`);
  console.log(`# FILTRO ${JSON.stringify(n)}`);
} finally {
  await db.$client.end();
}
