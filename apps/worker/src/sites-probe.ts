import { blockedByFilters, containsAnyWord, dealCategories, dealId, findWaves, WAVE_MINUTES, historyEntries, type OwnHistory, hotScore, HOT_LEVELS, isGeneric, isPriceGlitch, tasteScore } from "@rastreador/core";
import { createDb } from "@rastreador/db";
import { ownHistory } from "@rastreador/db/prices";
import { tasteOf } from "@rastreador/db/radar";
import { sql } from "drizzle-orm";
import { env } from "./env";

/*
 * Diagnóstico de las tandas (muchas ofertas del mismo tipo en una hora) (`pnpm --filter @rastreador/worker sites:probe`). Los registros son públicos:
 * solo totales por tipo, nunca textos, títulos, links, canales, palabras ni categorías que eligió una persona.
 */
const db = createDb(env.databaseUrl, { max: 2 });
type Row = Record<string, unknown>;
const q = async <T = Row>(s: ReturnType<typeof sql>) => (await db.execute(s)) as unknown as T[];
interface P { id: number; priceKeys: number[]; ch: string; text: string; prices: number[]; discountPct: number | null; flags: string[]; preview: string | null; links: string[]; storeLinks: { url: string; storeName: string }[]; priceNow: number | null; reactions: number; replies: number; bad: number; views: number; forwards: number; postedAt: Date; live: string | null; hot: boolean | null; reasons: string[] | null; sent: boolean; vote: number | null; matched: boolean; notified: boolean; delay: number | null }

try {
  const [u] = await q<{ id: string; lvl: number; inc: string[]; exc: string[]; bw: string[]; hw: string[]; kw: string[] }>(sql`
    select id, radar_hot_level as lvl, to_json(radar_cats_include) as inc, to_json(radar_cats_exclude) as exc, to_json(radar_block_words) as bw, to_json(radar_hot_words) as hw, to_json(radar_keywords) as kw
    from profiles where telegram_chat_id is not null order by (select count(*) from deal_subscriptions s where s.user_id = profiles.id) desc limit 1`);
  if (!u) throw new Error("sin perfil");
  const level = HOT_LEVELS[(u.lvl || 2) as 1 | 2 | 3];
  console.log(`# nivel ${u.lvl} (mín ${level.minScore}, tope ${level.dailyCap}) · incluye ${u.inc.length} · excluye ${u.exc.length} · bloqueadas ${u.bw.length} · destacadas ${u.hw.length} · buscadas ${u.kw.length}`);
  const rows = (await q<P>(sql`
    select p.id::int as id, p.channel_id as ch, p.private_from as priv, p.text, to_json(p.prices) as prices, p.discount_pct as "discountPct", to_json(p.flags) as flags, p.preview_title as preview, to_json(p.links) as links,
      p.store_links as "storeLinks", p.price_now as "priceNow", to_json(p.price_keys) as "priceKeys", p.reactions, p.replies, p.bad_reactions as bad, p.views, p.forwards, p.posted_at as "postedAt", p.live_state as live,
      m.hot, to_json(m.reasons) as reasons, m.sent_at is not null as sent, m.vote, m.user_id is not null as matched, m.notified_at is not null as notified,
      (extract(epoch from m.sent_at - p.posted_at)/60)::float8 as delay
    from deal_posts p join deal_subscriptions s on s.channel_id=p.channel_id and s.user_id=${u.id} and s.enabled
    left join deal_matches m on m.post_id=p.id and m.user_id=${u.id}
    where p.posted_at > now()-interval '4 days' and cardinality(p.links) > 0 and cardinality(p.prices) > 0 order by p.posted_at desc limit 7000`)).map((r) => ({ ...r, postedAt: new Date(r.postedAt) }));
  const hist = new Map<number, OwnHistory>();
  for (let i = 0; i < rows.length; i += 400) for (const [k, x] of await ownHistory(db, rows.slice(i, i + 400) as never)) hist.set(k, x);
  const taste = await tasteOf(db, u.id, u.kw);
  const f = { include: u.inc, exclude: u.exc, blockWords: u.bw } as never;
  const sc = rows.map((p) => {
    const r = hotScore({ ...p, badReactions: p.bad, hasLink: true, today: p.postedAt, known: historyEntries(hist.get(p.id)) } as never, u.hw);
    const t = tasteScore(p.text, taste, !u.inc.length);
    const b = blockedByFilters(p.text, f);
    return { p, r, raw: r.score, t: t.score, score: r.score > 0 ? r.score + t.score : r.score, why: b.blocked ? (b.why!.startsWith('"') ? "palabra bloqueada" : b.why === "fuera de tus categorías" ? "fuera de categorías" : "categoría excluida") : "", glitch: isPriceGlitch(p), gen: isGeneric(p.text), cat: dealCategories(p.text) };
  });
  const link = (x: (typeof sc)[number]) => x.p.links.length > 0 || x.p.storeLinks.length > 0;
  // Qué palabra bloqueada frena perfumes: solo si es del tema o no, nunca cuál.
  const [al] = await q<{ a: string[] }>(sql`select to_json(radar_cats_always) as a from profiles where id = ${u.id}`);
  const scents = sc.filter((x) => x.cat.includes("perfumes"));
  console.log(`# CON EL PERMISO: ${al!.a.length} categorías siempre visibles · perfumes frenados antes ${scents.filter((x) => x.why).length}, ahora ${scents.filter((x) => blockedByFilters(x.p.text, { include: u.inc, exclude: u.exc, blockWords: u.bw, always: al!.a }).blocked).length} de ${scents.length}`);
  const people = await q<{ n: number }>(sql`select count(*)::int as n from profiles`);
  const scent = /perfum|parfum|colonia|fragancia|^(edp|edt|eau)/i;
  const stopped = sc.filter((x) => x.why && x.cat.includes("perfumes")).map((x) => containsAnyWord(x.p.text, u.bw));
  console.log(`# perfiles ${people[0]!.n} · perfumes frenados ${stopped.length}: por palabra del tema ${stopped.filter((w) => w && scent.test(w)).length}, por otra palabra ${stopped.filter((w) => w && !scent.test(w)).length} (${new Set(stopped.filter((w) => w && !scent.test(w))).size} distintas), por categoría ${stopped.filter((w) => !w).length} · palabras del tema en la lista ${u.bw.filter((w) => scent.test(w)).length} · categoría perfumes silenciada ${u.exc.includes("perfumes")}`);
  // Tandas: cuántos mensajes agrupados habrían salido, revisando cada 5 minutos como el Radar.
  const good = sc
    .filter((x) => !x.why && link(x) && x.raw >= level.minScore && x.t > -3 && (x.r.saved ?? 0) > 0)
    .map((x) => ({ at: x.p.postedAt.getTime(), postId: x.p.id, cats: x.cat, saved: x.r.saved!, deal: dealId({ text: x.p.text, previewTitle: x.p.preview, storeLinks: x.p.storeLinks, links: x.p.links, prices: x.p.prices }) }));
  const first = Math.min(...sc.map((x) => x.p.postedAt.getTime()));
  const span = (Date.now() - first) / 86_400_000;
  console.log(`# ${sc.length} mensajes en ${span.toFixed(1)} días · buenas con ahorro ${good.length}`);
  for (const [min, saving] of [[6, 15000], [8, 15000], [8, 30000], [12, 15000]] as const) {
    const ids: ReturnType<typeof dealId>[] = [];
    const last = new Map<string, number>();
    const waves: string[] = [];
    const kinds = new Map<string, number>();
    for (let now = first; now < Date.now(); now += 300_000) {
      const fresh = good.filter((g) => g.saved >= saving && g.at <= now && now - g.at < WAVE_MINUTES * 60_000);
      if (fresh.length < min) continue;
      for (const w of findWaves(fresh, ids, min)) {
        if (now - (last.get(w.cat) ?? 0) < 2 * 3_600_000) continue;
        last.set(w.cat, now);
        if (!kinds.has(w.cat)) kinds.set(w.cat, kinds.size + 1);
        ids.push(...w.best.map((b) => b.deal));
        waves.push(`${new Date(now - 3 * 3_600_000).toISOString().slice(5, 16)} ${w.cat === "perfumes" ? "perfumes" : `tipo ${kinds.get(w.cat)}`}: ${w.total} (ahorro ${w.best[0]!.saved} a ${w.best.at(-1)!.saved})`);
      }
    }
    console.log(`# desde ${min} ofertas de $${saving}+: ${(waves.length / span).toFixed(1)} mensajes al día · ${waves.slice(0, 14).join(" | ")}`);
  }
} finally {
  await db.$client.end();
}
