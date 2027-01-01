import { blockedByFilters, dealCategories, dealId, hotGate, isRepeatDeal, historyEntries, type OwnHistory, hotScore, HOT_LEVELS, isGeneric, isPriceGlitch, tasteScore } from "@rastreador/core";
import { createDb } from "@rastreador/db";
import { ownHistory } from "@rastreador/db/prices";
import { tasteOf } from "@rastreador/db/radar";
import { sql } from "drizzle-orm";
import { env } from "./env";

/*
 * Diagnóstico de por qué no se avisó un tema (TEMA) en 48 h (`pnpm --filter @rastreador/worker sites:probe`). Los registros son públicos:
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

const TEMA = "perfum|parfum|\\m(edp|edt|colonia|fragancia|eau de)\\M";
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
    where p.posted_at > now()-interval '48 hours' and concat(p.text, ' ', p.preview_title) ~* ${TEMA} order by p.posted_at desc limit 1500`)).map((r) => ({ ...r, postedAt: new Date(r.postedAt) }));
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
  console.log(`# mensajes del tema en 48 h: ${sc.length} · distintos canales ${new Set(sc.map((x) => x.p.ch)).size} · enviados ${sc.filter((x) => x.p.sent).length} · elegidos ${sc.filter((x) => x.p.matched).length}`);
  const link = (x: (typeof sc)[number]) => x.p.links.length > 0 || x.p.storeLinks.length > 0;
  const code = (w: string) => (w === "categoría excluida" ? "F1" : w === "palabra bloqueada" ? "F2" : w ? "F3" : "sin filtro");
  const pct = (x: (typeof sc)[number]) => (x.p.discountPct == null ? "sin %" : x.p.discountPct >= 80 ? "80+" : x.p.discountPct >= 60 ? "60-79" : x.p.discountPct >= 40 ? "40-59" : "<40");
  for (const [name, xs] of [["todos", sc], ["con 60 % o más", sc.filter((x) => (x.p.discountPct ?? 0) >= 60)], ["con ahorro comprobado", sc.filter((x) => x.r.saved)], ["conversación (sin link)", sc.filter((x) => !link(x))]] as const) {
    console.log(`# == ${name}: ${xs.length}`);
    if (!xs.length) continue;
    console.log(`#   filtro ${tally(xs.map((x) => code(x.why)))} · con link ${xs.filter(link).length} · precio ${tally(xs.map((x) => band(x.p.priceNow)))} · dcto ${tally(xs.map(pct))} · precios por mensaje ${tally(xs.map((x) => (x.p.prices.length > 3 ? "lista" : String(x.p.prices.length))))}`);
    console.log(`#   puntaje propio ${tally(xs.map((x) => String(x.raw)))} · gusto ${tally(xs.map((x) => String(x.t)))} · con historial ${xs.filter((x) => hist.has(x.p.id)).length} · categorías por mensaje ${tally(xs.map((x) => String(x.cat.length)))}`);
    console.log(`#   motivos ${tally(xs.flatMap((x) => x.r.reasons).map(clean))}`);
    console.log(`#   ahorro comprobado ${tally(xs.map((x) => (!x.r.saved ? "no" : x.r.saved >= 30000 ? "30 mil+" : x.r.saved >= 15000 ? "15-30" : "<15")))} · hace ${tally(xs.map((x) => `${Math.floor((Date.now() - x.p.postedAt.getTime()) / 21_600_000) * 6}h`))}`);
  }
  const [fw] = await q(sql`select count(*) filter (where p.private_from is not null)::int as reenviados, count(distinct p.private_from)::int as origenes, count(m.sent_at) filter (where p.private_from is not null)::int as avisados, count(*)::int as mensajes
    from deal_posts p left join deal_matches m on m.post_id = p.id and m.user_id = ${u.id} where p.created_at > now() - interval '24 hours'`);
  console.log(`# REENVIADOS PRIVADOS 24 h: ${JSON.stringify(fw)}`);
  const [live] = await q(sql`select (extract(epoch from now() - max(updated_at))/60)::int as minutos from bot_state where id = 'radar_live'`);
  console.log(`# RADAR DEL PC: último latido hace ${JSON.stringify(live)}`);
  const recent = await q<{ h: string; n: number; priv: number; perf: number; elegidos: number; avisados: number; sin_procesar: number }>(sql`
    select to_char(date_trunc('hour', p.created_at at time zone 'America/Santiago'), 'DD HH24') as h, count(*)::int as n, count(p.private_from)::int as priv,
      count(*) filter (where concat(p.text, ' ', p.preview_title) ~* ${TEMA})::int as perf, count(m.post_id)::int as elegidos, count(m.sent_at)::int as avisados,
      count(m.post_id) filter (where m.notified_at is null)::int as sin_procesar
    from deal_posts p join deal_subscriptions s on s.channel_id = p.channel_id and s.user_id = ${u.id} and s.enabled left join deal_matches m on m.post_id = p.id and m.user_id = ${u.id}
    where p.created_at > now() - interval '14 hours' group by 1 order by 1`);
  for (const x of recent) console.log(`# hora ${x.h}: ${x.n} mensajes · privados ${x.priv} · perfumes ${x.perf} · elegidos ${x.elegidos} · avisados ${x.avisados} · sin procesar ${x.sin_procesar}`);
  const pv = sc.filter((x) => (x.p as unknown as { priv: string | null }).priv);
  console.log(`# perfumes reenviados de privado: ${pv.length} · avisados ${pv.filter((x) => x.p.sent).length} · con palabra bloqueada ${pv.filter((x) => x.why).length}`);
  // Perfumes llegados después del arreglo (1 ene, 12:00 UTC): uno por uno, solo números.
  for (const x of sc.filter((y) => y.p.postedAt.getTime() > Date.parse("2027-01-01T12:00:00Z")))
    console.log(`# DESPUÉS: $${x.p.priceNow ?? "?"} · dcto ${x.p.discountPct ?? "-"} · precios ${x.p.prices.length} · propio ${x.raw} · gusto ${x.t} · ahorro ${x.r.saved ?? "-"} · bloqueo ${x.why ? "sí" : "no"} · link ${link(x) ? "sí" : "no"} · ${x.r.reasons.map(clean).join(", ")}`);
  const late = await q<{ min: number; n: number }>(sql`select (extract(epoch from p.created_at - p.posted_at)/60)::int / 15 * 15 as min, count(*)::int as n from deal_posts p where p.created_at > now() - interval '14 hours' and concat(p.text, ' ', p.preview_title) ~* ${TEMA} group by 1 order by 1 limit 12`);
  console.log(`# demora en leer los perfumes (min): ${late.map((x) => `${x.min}+: ${x.n}`).join(" · ")}`);
  const ids: ReturnType<typeof dealId>[] = [];
  const out: { at: number; ch: string; saved: number; now: number }[] = [];
  let able = 0;
  for (const x of sc.filter((y) => !y.why && link(y)).sort((a, b) => a.p.postedAt.getTime() - b.p.postedAt.getTime())) {
    const score = x.raw > 0 ? x.raw + tasteScore(x.p.text, taste, !u.inc.length, x.r.saved).score : x.raw;
    const id = dealId({ text: x.p.text, previewTitle: x.p.preview, storeLinks: x.p.storeLinks, links: x.p.links, prices: x.p.prices });
    if (score < level.minScore || isRepeatDeal(id, ids)) continue;
    able++;
    const at = x.p.postedAt.getTime();
    const n = (h: number, ch?: string) => out.filter((o) => at - o.at < h * 3_600_000 && (!ch || o.ch === ch)).length;
    if (!hotGate({ ageMin: 2, score, bornScore: score, level, used24h: n(24), used6h: n(6), channel1h: n(1, x.p.ch) })) continue;
    ids.push(id);
    out.push({ at, ch: x.p.ch, saved: x.r.saved ?? 0, now: x.p.priceNow ?? 0 });
  }
  console.log(`# CON EL CAMBIO: aptos ${able} (con copias), saldrían ${out.length}: ${out.map((o) => `$${o.now} ahorra $${o.saved}`).join(" · ")}`);
} finally {
  await db.$client.end();
}
