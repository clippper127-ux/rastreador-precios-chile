import { blockedByFilters, dealCategories, historyEntries, hotGate, type OwnHistory, dealId, isRepeatDeal, hotScore, HOT_LEVELS, isGeneric, isPriceGlitch, tasteScore } from "@rastreador/core";
import { createDb } from "@rastreador/db";
import { ownHistory } from "@rastreador/db/prices";
import { tasteOf } from "@rastreador/db/radar";
import { sql } from "drizzle-orm";
import { env } from "./env";

/*
 * Diagnóstico de los avisos de los últimos 7 días (`pnpm --filter @rastreador/worker sites:probe`). Los registros son públicos:
 * solo totales por tipo, nunca textos, títulos, links, canales, palabras ni categorías que eligió una persona.
 */
const db = createDb(env.databaseUrl, { max: 2 });
type Row = Record<string, unknown>;
const q = async <T = Row>(s: ReturnType<typeof sql>) => (await db.execute(s)) as unknown as T[];
const tally = (xs: string[]) =>
  Object.entries(xs.reduce<Record<string, number>>((o, x) => ((o[x] = (o[x] ?? 0) + 1), o), {})).sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, n]) => `${k}: ${n}`).join(" · ");
const clean = (r: string) => r.replace(/".*"/g, '"…"').replace(/\$?[\d.,/]+/g, "N").replace(/^Coincide.*|^Pediste.*|^Baj.*/i, (m) => m.split(" ")[0]!).slice(0, 55);
const band = (n: number | null) => (n == null ? "sin precio" : n < 1000 ? "<1 mil" : n < 5000 ? "1-5 mil" : n < 20000 ? "5-20 mil" : n < 100000 ? "20-100 mil" : ">100 mil");
interface P { id: number; priceKeys: number[]; ch: string; text: string; prices: number[]; discountPct: number | null; flags: string[]; preview: string | null; links: string[]; storeLinks: { url: string; storeName: string }[]; priceNow: number | null; reactions: number; replies: number; bad: number; views: number; forwards: number; postedAt: Date; live: string | null; hot: boolean | null; reasons: string[] | null; sent: boolean; vote: number | null; matched: boolean; notified: boolean; delay: number | null }

try {
  const [u] = await q<{ id: string; lvl: number; inc: string[]; exc: string[]; bw: string[]; hw: string[]; kw: string[] }>(sql`
    select id, radar_hot_level as lvl, to_json(radar_cats_include) as inc, to_json(radar_cats_exclude) as exc, to_json(radar_block_words) as bw, to_json(radar_hot_words) as hw, to_json(radar_keywords) as kw
    from profiles where telegram_chat_id is not null order by (select count(*) from deal_subscriptions s where s.user_id = profiles.id) desc limit 1`);
  if (!u) throw new Error("sin perfil");
  const level = HOT_LEVELS[(u.lvl || 2) as 1 | 2 | 3];
  console.log(`# nivel ${u.lvl} (mín ${level.minScore}, tope ${level.dailyCap}) · incluye ${u.inc.length} · excluye ${u.exc.length} · bloqueadas ${u.bw.length} · destacadas ${u.hw.length} · buscadas ${u.kw.length}`);
  const [v] = await q(sql`select count(*) filter (where vote=1)::int as si, count(*) filter (where vote=-1)::int as no, count(*) filter (where sent_at is not null)::int as enviadas from deal_matches where user_id=${u.id}`);
  console.log(`# votos de siempre ${JSON.stringify(v)}`);
  const days = await q<{ d: string; n: number }>(sql`select to_char(sent_at at time zone 'America/Santiago','MM-DD') as d, count(*)::int as n from deal_matches where user_id=${u.id} and sent_at > now()-interval '7 days' group by 1 order by 1`);
  console.log(`# enviadas por día: ${days.map((x) => `${x.d}=${x.n}`).join(" ")}`);
  const rows = (await q<P>(sql`
    select p.id::int as id, p.channel_id as ch, p.text, to_json(p.prices) as prices, p.discount_pct as "discountPct", to_json(p.flags) as flags, p.preview_title as preview, to_json(p.links) as links,
      p.store_links as "storeLinks", p.price_now as "priceNow", to_json(p.price_keys) as "priceKeys", p.reactions, p.replies, p.bad_reactions as bad, p.views, p.forwards, p.posted_at as "postedAt", p.live_state as live,
      m.hot, to_json(m.reasons) as reasons, m.sent_at is not null as sent, m.vote, m.user_id is not null as matched, m.notified_at is not null as notified,
      (extract(epoch from m.sent_at - p.posted_at)/60)::float8 as delay
    from deal_posts p join deal_subscriptions s on s.channel_id=p.channel_id and s.user_id=${u.id} and s.enabled
    left join deal_matches m on m.post_id=p.id and m.user_id=${u.id}
    where p.posted_at > now()-interval '7 days' and (cardinality(p.links)>0 or jsonb_array_length(p.store_links)>0) order by (m.user_id is null), p.posted_at desc limit 6000`)).map((r) => ({ ...r, postedAt: new Date(r.postedAt) }));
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
  const sent = sc.filter((x) => x.p.sent);
  const desc = (name: string, xs: typeof sc) => {
    console.log(`# == ${name}: ${xs.length}`);
    if (!xs.length) return;
    console.log(`#   motivos ${tally(xs.flatMap((x) => (x.p.reasons ?? x.r.reasons).flatMap((y) => y.replace(/^🔥 Oferta destacada: /, "").split(" · ")).map(clean)))}`);
    const save = (x: (typeof sc)[number]) => {
      const now = x.p.priceNow;
      const known = historyEntries(hist.get(x.p.id)).map((h) => h.price);
      return now == null || !known.length ? null : { clp: Math.min(...known) - now, pct: Math.round((1 - now / Math.min(...known)) * 100) };
    };
    const sv = xs.map(save);
    console.log(`#   ahorro real contra su mínimo ${tally(sv.map((v) => (!v ? "sin dato" : v.clp <= 0 ? "ninguno" : v.clp < 2000 ? "<2 mil" : v.clp < 5000 ? "2-5 mil" : v.clp < 15000 ? "5-15 mil" : ">15 mil")))} · en % ${tally(sv.map((v) => (!v ? "sin dato" : v.pct <= 0 ? "0" : v.pct < 15 ? "<15" : v.pct < 30 ? "15-29" : v.pct < 50 ? "30-49" : "50+")))}`);
    console.log(`#   precio ${tally(xs.map((x) => band(x.p.priceNow)))}`);
    console.log(`#   puntaje hoy ${tally(xs.map((x) => (x.score < level.minScore ? "bajo el mínimo" : x.score < level.minScore + 3 ? "justo" : "alto")))} · sin categoría reconocida ${xs.filter((x) => !x.cat.length).length} · genéricos ${xs.filter((x) => x.gen).length} · bloqueadas hoy ${xs.filter((x) => x.why).length} (${tally(xs.filter((x) => x.why).map((x) => x.why))})`);
    console.log(`#   gusto ${tally(xs.map((x) => String(x.t)))} · estado ${tally(xs.map((x) => x.p.live ?? "sin saber"))} · con historial propio ${xs.filter((x) => hist.has(x.p.id)).length} · sin precio anterior ${xs.filter((x) => x.p.prices.length < 2).length}`);
  };
  console.log(`# mensajes con link: ${rows.length}, los no elegidos cubren ${((Date.now() - Math.min(...rows.filter((x) => !x.matched).map((x) => x.postedAt.getTime()))) / 86_400_000).toFixed(1)} días`);
  desc("enviadas", sent);
  desc("  con 👍", sent.filter((x) => x.p.vote === 1));
  desc("  con 👎", sent.filter((x) => x.p.vote === -1));
  desc("  destacadas (no pedidas)", sent.filter((x) => x.p.hot));
  desc("  no destacadas", sent.filter((x) => !x.p.hot));
  const ds = sent.map((x) => x.p.delay!).sort((a, b) => a - b);
  console.log(`# demora min: mediana ${ds[ds.length >> 1]?.toFixed(1)} · p90 ${ds[Math.floor(ds.length * 0.9)]?.toFixed(1)}`);
  desc("elegidas pero frenadas al final (repetida, agotada, más barata afuera)", sc.filter((x) => x.p.matched && x.p.notified && !x.p.sent));
  const idOf = (p: P) => dealId({ text: p.text, previewTitle: p.preview, storeLinks: p.storeLinks, links: p.links, prices: p.prices });
  const known = sc.filter((x) => x.p.matched).map((x) => idOf(x.p));
  const all = sc.filter((x) => !x.p.matched);
  const rep = new Set(all.filter((x) => (x.score >= level.minScore - 1 || x.glitch) && isRepeatDeal(idOf(x.p), known)).map((x) => x.p.id));
  console.log(`# no elegidas pero repetidas de una ya elegida: ${rep.size}`);
  const lost = all.filter((x) => !rep.has(x.p.id));
  desc("no elegidas con puntaje suficiente y sin filtro", lost.filter((x) => x.score >= level.minScore && !x.why));
  desc("no elegidas con puntaje suficiente, frenadas por filtro", lost.filter((x) => x.score >= level.minScore && x.why && !x.glitch));
  desc("frenadas solo por el gusto", lost.filter((x) => x.raw >= level.minScore && x.score < level.minScore && !x.why));
  desc("errores de precio evidentes no enviados", lost.filter((x) => x.glitch));
  desc("quedaron a 1 punto", lost.filter((x) => x.score === level.minScore - 1 && !x.why));
  // Simulación: qué habría salido con cada umbral de ahorro, pasando por los mismos topes, repetidas y bloqueos.
  const win = sc.filter((x) => Date.now() - x.p.postedAt.getTime() < 2.8 * 86_400_000).sort((a, b) => a.p.postedAt.getTime() - b.p.postedAt.getTime());
  for (const min of [Infinity, 50_000, 30_000, 20_000, 15_000]) {
    const out: { at: number; ch: string; x: (typeof sc)[number]; score: number }[] = [];
    const ids: ReturnType<typeof idOf>[] = [];
    let able = 0;
    for (const x of win) {
      if (x.why) continue;
      const score = x.raw > 0 ? x.raw + tasteScore(x.p.text, taste, !u.inc.length, (x.r.saved ?? 0) >= min ? Infinity : 0).score : x.raw;
      if (score < level.minScore) continue;
      const id = idOf(x.p);
      if (isRepeatDeal(id, ids)) continue;
      able++;
      const at = x.p.postedAt.getTime();
      const n = (h: number, ch?: string) => out.filter((o) => at - o.at < h * 3_600_000 && (!ch || o.ch === ch)).length;
      if (!x.glitch && !hotGate({ ageMin: 2, score, bornScore: score, level, used24h: n(24), used6h: n(6), channel1h: n(1, x.p.ch) })) continue;
      ids.push(id);
      out.push({ at, ch: x.p.ch, x, score });
    }
    desc(`SIMULACIÓN ahorro >= ${min}: aptas ${able}, saldrían ${(out.length / 2.8).toFixed(1)} al día`, out.map((o) => o.x));
  }
  const fixed = lost.filter((x) => x.glitch && !x.why);
  console.log(`# errores evidentes no enviados, sin filtro, por antigüedad: ${tally(fixed.map((x) => `hace ${Math.floor((Date.now() - x.p.postedAt.getTime()) / 21_600_000) * 6} h`))}`);
  const g = sc.filter((x) => x.glitch);
  console.log(`# errores de precio detectados ${g.length}, siguen sumando ${g.filter((x) => x.r.reasons.some((y) => y.includes("casi seguro"))).length}, a menos de $100: ${g.filter((x) => (x.p.priceNow ?? 999) < 100).length} (siguen ${g.filter((x) => (x.p.priceNow ?? 999) < 100 && x.score >= 5).length})`);
  const [last] = await q(sql`select count(*) filter (where sent_at>now()-interval '24 hours')::int as h24, count(*) filter (where notified_at is null and created_at > now()-interval '2 days')::int as pendientes from deal_matches where user_id=${u.id}`);
  console.log(`# ${JSON.stringify(last)}`);
} finally {
  await db.$client.end();
}
