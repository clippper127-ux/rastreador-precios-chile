import {
  HUNT_ANGLES,
  anonymize,
  askWebSearch,
  chileToday,
  couponLooksDead,
  detectStore,
  extractCoupons,
  extractJson,
  foldText,
  huntPrompt,
  huntTarget,
  llmProviders,
  mergeHunt,
  parseHuntAnswer,
  verifyPrompt,
  webSearchProviders,
  type HuntCandidate,
  type HuntSourceKind,
  type LlmProvider,
} from "@rastreador/core";
import { and, desc, eq, gte, inArray, lt, or, sql, type AnyColumn } from "drizzle-orm";
import { markAiKey, storedAiProviders } from "./ai-keys";
import type { Database } from "./client";
import * as schema from "./schema";

/*
 * Buscador profundo de cupones (Cupones → Buscador). Tres partes, que se van sumando a la misma búsqueda:
 * 1. Internet, con IAs que buscan en la web desde su API oficial (Gemini con Google Search, Groq compound):
 *    un "frente" por tipo de fuente (sitio oficial, redes, foros, bancos, Telegram público, sitios de cupones)
 *    y después una segunda vuelta que revisa si los códigos encontrados siguen funcionando hoy.
 * 2. Lo que ya leyó el Radar (todos los canales y grupos, últimos 30 días): al tiro, sin IA.
 * 3. Telegram con la cuenta dedicada (lo hace el radar, en el PC o en GitHub): busca en sus chats y en
 *    canales públicos de cupones. Tarda unos minutos.
 * No se prueban los códigos en la caja de las tiendas: la confianza sale de fechas, fuentes y comentarios.
 */

export type HuntPart = "pending" | "running" | "done" | "error" | "skipped";

export interface HuntLogLine {
  at: string;
  text: string;
}

/** Búsquedas por persona al día (cada una gasta ~7 búsquedas del plan gratis de la IA). */
export const HUNTS_PER_DAY = 15;
/** Si la web se cortó a mitad (límite de tiempo de Vercel), el radar la retoma después de esto. */
const STALE_WEB_MS = 4 * 60_000;
/** Búsquedas más viejas que esto ya no se procesan (si el radar estuvo apagado). */
const MAX_AGE_MS = 3 * 3_600_000;

export async function createHunt(db: Database, userId: string, store: string, extra?: string): Promise<string> {
  // Limpieza: las búsquedas se guardan 30 días.
  await db.delete(schema.couponHunts).where(lt(schema.couponHunts.createdAt, new Date(Date.now() - 30 * 86_400_000)));
  const [row] = await db
    .insert(schema.couponHunts)
    .values({ userId, store: store.trim().slice(0, 40), extra: extra?.trim().slice(0, 60) || null })
    .returning({ id: schema.couponHunts.id });
  return row!.id;
}

export async function getHunt(db: Database, userId: string, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return undefined;
  return db.query.couponHunts.findFirst({ where: and(eq(schema.couponHunts.id, id), eq(schema.couponHunts.userId, userId)) });
}

export async function listHunts(db: Database, userId: string, limit = 10) {
  return db
    .select({
      id: schema.couponHunts.id,
      store: schema.couponHunts.store,
      extra: schema.couponHunts.extra,
      createdAt: schema.couponHunts.createdAt,
      found: sql<number>`jsonb_array_length(${schema.couponHunts.candidates})`,
    })
    .from(schema.couponHunts)
    .where(eq(schema.couponHunts.userId, userId))
    .orderBy(desc(schema.couponHunts.createdAt))
    .limit(limit);
}

/** Suma candidatos y una línea al registro, sin pisar lo que otra parte esté agregando a la vez. */
async function append(db: Database, id: string, candidates: HuntCandidate[], text?: string, set: Partial<typeof schema.couponHunts.$inferInsert> = {}) {
  const line: HuntLogLine[] = text ? [{ at: new Date().toISOString(), text: text.slice(0, 200) }] : [];
  await db
    .update(schema.couponHunts)
    .set({
      ...set,
      candidates: sql`${schema.couponHunts.candidates} || ${JSON.stringify(candidates)}::jsonb`,
      log: sql`${schema.couponHunts.log} || ${JSON.stringify(line)}::jsonb`,
      updatedAt: new Date(),
    })
    .where(eq(schema.couponHunts.id, id));
}

/** IAs que pueden buscar en internet: las del .env y las pegadas en Ajustes. */
export async function huntProviders(db: Database): Promise<(LlmProvider & { keyId?: string })[]> {
  const stored = await storedAiProviders(db).catch(() => []);
  const env = llmProviders();
  const all = [...env, ...stored.filter((s) => !env.some((e) => e.id === s.id && e.key === s.key))];
  // webSearchProviders cambia el modelo de Groq: se conserva el keyId para anotar errores en Ajustes.
  return webSearchProviders(all).map((p) => ({ ...p, keyId: stored.find((s) => s.id === p.id && s.key === p.key)?.keyId }));
}

// ─── 2. Lo que ya leyó el Radar ──────────────────────────────────────────────

const linkOf = (handle: string | null, externalId: number | null | undefined) => (handle && externalId ? `https://t.me/${handle}/${externalId}` : undefined);
const dateOf = (d: Date) => chileToday(d);
const lineWith = (text: string, code: string) =>
  anonymize(text.split(/\n+/).find((l) => l.toUpperCase().includes(code)) ?? text)
    .replace(/\s+/g, " ")
    .slice(0, 240);

/** Cupones del Radar (todos los canales y grupos) que calzan con la tienda/búsqueda, últimos `days` días. */
export async function searchRadar(db: Database, store: string, extra?: string, days = 30): Promise<HuntCandidate[]> {
  const since = new Date(Date.now() - days * 86_400_000);
  const terms = [store, extra].map((t) => t?.trim()).filter((t): t is string => !!t && t.length >= 2);
  const like = (col: AnyColumn) => (terms.length ? or(...terms.map((t) => sql`${col} ilike ${`%${t}%`}`)) : undefined);
  const out: HuntCandidate[] = [];

  const coupons = await db
    .select({ c: schema.dealCoupons, ch: schema.dealChannels, post: { externalId: schema.dealPosts.externalId, text: schema.dealPosts.text } })
    .from(schema.dealCoupons)
    .innerJoin(schema.dealChannels, eq(schema.dealChannels.id, schema.dealCoupons.channelId))
    .leftJoin(schema.dealPosts, eq(schema.dealPosts.id, schema.dealCoupons.postId))
    .where(and(gte(schema.dealCoupons.lastSeenAt, since), terms.length ? or(like(schema.dealCoupons.store), like(schema.dealCoupons.benefit), like(schema.dealPosts.text)) : undefined))
    .orderBy(desc(schema.dealCoupons.lastSeenAt))
    .limit(150);
  for (const { c, ch, post } of coupons) {
    out.push({
      code: c.code,
      store: c.store ?? (store || undefined),
      benefit: c.benefit ?? undefined,
      minPurchase: c.minPurchase ?? undefined,
      source: {
        kind: "telegram",
        title: ch.title ?? ch.handle ?? "Telegram",
        url: linkOf(ch.handle, post?.externalId),
        date: dateOf(c.lastSeenAt),
        quote: post?.text ? lineWith(post.text, c.code) : undefined,
        works: c.expiredAt ? false : null,
      },
    });
  }

  // Mensajes con "cupón/código" que no quedaron en la tabla de cupones (formatos raros).
  const posts = await db
    .select({ p: { externalId: schema.dealPosts.externalId, text: schema.dealPosts.text, postedAt: schema.dealPosts.postedAt, links: schema.dealPosts.links }, ch: schema.dealChannels })
    .from(schema.dealPosts)
    .innerJoin(schema.dealChannels, eq(schema.dealChannels.id, schema.dealPosts.channelId))
    .where(and(gte(schema.dealPosts.postedAt, since), sql`${schema.dealPosts.text} ~* '(cup[oó]n|c[oó]digo|code)'`, like(schema.dealPosts.text)))
    .orderBy(desc(schema.dealPosts.postedAt))
    .limit(300);
  for (const { p, ch } of posts) {
    for (const k of extractCoupons(p.text)) {
      out.push({
        code: k.code,
        store: detectStore(p.text, p.links) ?? (store || undefined),
        benefit: k.benefit,
        minPurchase: k.minPurchase,
        source: {
          kind: "telegram",
          title: ch.title ?? ch.handle ?? "Telegram",
          url: linkOf(ch.handle, p.externalId),
          date: dateOf(p.postedAt),
          quote: lineWith(p.text, k.code),
          works: couponLooksDead(p.text, k.code) ? false : null,
        },
      });
    }
  }
  return keepStore(out, store);
}

/** Si se buscó una tienda, descarta los cupones que dicen ser de otra. */
function keepStore(list: HuntCandidate[], store: string): HuntCandidate[] {
  const want = foldText(store).replace(/[^a-z0-9]/g, "");
  if (!want) return list;
  return list.filter((c) => {
    const s = c.store ? foldText(c.store).replace(/[^a-z0-9]/g, "") : "";
    return !s || s.includes(want) || want.includes(s);
  });
}

// ─── 1. Internet ─────────────────────────────────────────────────────────────

/**
 * Corre la parte de internet. `ifNoAi`: qué hacer si no hay ninguna IA que busque ("wait" = dejarla para el
 * radar, que tiene las claves del .env; "skip" = saltarla). `budgetMs`: tiempo total disponible.
 */
export async function runWebHunt(
  db: Database,
  id: string,
  opts: { ifNoAi: "wait" | "skip"; budgetMs: number; fetchImpl?: typeof fetch; providers?: (LlmProvider & { keyId?: string })[] },
): Promise<void> {
  const started = Date.now();
  const hunt = await db.query.couponHunts.findFirst({ where: eq(schema.couponHunts.id, id) });
  if (!hunt) return;
  const today = chileToday();

  // El Radar primero: es instantáneo.
  if (!hunt.log || !(hunt.log as HuntLogLine[]).some((l) => l.text.startsWith("Radar:"))) {
    const radar = await searchRadar(db, hunt.store, hunt.extra ?? undefined).catch(() => []);
    await append(db, id, radar, `Radar: ${radar.length ? `${new Set(radar.map((c) => c.code)).size} códigos en tus canales y grupos` : "nada en los últimos 30 días"}`);
  }

  const providers = opts.providers ?? (await huntProviders(db));
  if (!providers.length) {
    await append(
      db,
      id,
      [],
      opts.ifNoAi === "wait" ? "Internet: la web no tiene una IA que busque; lo hace el radar en unos minutos." : "Internet: no hay ninguna IA que busque en la web (Gemini o Groq).",
      { webStatus: opts.ifNoAi === "wait" ? "pending" : "skipped" },
    );
    return;
  }
  await db.update(schema.couponHunts).set({ webStatus: "running", webStartedAt: new Date() }).where(eq(schema.couponHunts.id, id));

  const target = huntTarget(hunt.store, hunt.extra ?? undefined);
  const onError = (p: LlmProvider & { keyId?: string }, msg: string) => {
    console.warn(`[cupones] ${msg}`);
    if (p.keyId && !/vacía/.test(msg)) void markAiKey(db, p.keyId, msg);
  };
  const remaining = () => opts.budgetMs - (Date.now() - started);
  let anyOk = false;

  // Todos los frentes a la vez, repartidos entre las IAs disponibles.
  await Promise.all(
    HUNT_ANGLES.map(async (angle, i) => {
      const answer = await askWebSearch(huntPrompt(angle, target, today), {
        providers,
        start: i,
        fetchImpl: opts.fetchImpl,
        timeoutMs: Math.max(10_000, Math.min(45_000, remaining() - 5_000)),
        onError: (p, m) => onError(p, m),
      });
      if (!answer) return append(db, id, [], `${angle.label}: ninguna IA respondió`);
      anyOk = true;
      let found: HuntCandidate[] = [];
      try {
        found = keepStore(parseHuntAnswer(extractJson(answer.text), angle.kind, today, { pages: answer.sources, defaultStore: hunt.store }), hunt.store);
      } catch {
        /* la IA no devolvió JSON: cuenta como nada encontrado */
      }
      const p = answer.provider as LlmProvider & { keyId?: string };
      if (p.keyId) void markAiKey(db, p.keyId, null);
      await append(db, id, found, `${angle.label}: ${found.length ? `${found.length} códigos` : "nada"} (${answer.provider.name}, ${answer.sources.length} páginas)`);
    }),
  );

  // Segunda vuelta: ¿siguen funcionando hoy? Solo los que no tienen confianza alta y no están vencidos.
  const fresh = await db.query.couponHunts.findFirst({ where: eq(schema.couponHunts.id, id), columns: { candidates: true } });
  const merged = mergeHunt((fresh?.candidates ?? []) as HuntCandidate[], today);
  const toCheck = merged.filter((c) => c.status !== "vencido" && c.confidence !== "alta").slice(0, 8);
  if (anyOk && toCheck.length && remaining() > 15_000) {
    const answer = await askWebSearch(verifyPrompt(toCheck, today), {
      providers,
      start: 1,
      fetchImpl: opts.fetchImpl,
      timeoutMs: Math.min(40_000, remaining() - 3_000),
      onError: (p, m) => onError(p, m),
    });
    let found: HuntCandidate[] = [];
    if (answer) {
      try {
        const wanted = new Set(toCheck.map((c) => c.code));
        found = parseHuntAnswer(extractJson(answer.text), "web", today, { pages: answer.sources, defaultStore: hunt.store }).filter((c) => wanted.has(c.code));
      } catch {
        /* sin JSON */
      }
    }
    await append(db, id, found, `Revisión de vigencia: ${answer ? `${found.length} reportes sobre ${toCheck.length} códigos` : "ninguna IA respondió"}`);
  }
  await append(db, id, [], undefined, { webStatus: anyOk ? "done" : "error" });
}

// ─── Para el radar (PC o GitHub) ─────────────────────────────────────────────

/** Búsquedas cuya parte de internet quedó para el radar (sin IA en la web, o cortada por tiempo). */
export async function huntsNeedingWeb(db: Database): Promise<string[]> {
  const rows = await db
    .select({ id: schema.couponHunts.id })
    .from(schema.couponHunts)
    .where(
      and(
        gte(schema.couponHunts.createdAt, new Date(Date.now() - MAX_AGE_MS)),
        or(
          eq(schema.couponHunts.webStatus, "pending"),
          and(eq(schema.couponHunts.webStatus, "running"), lt(schema.couponHunts.webStartedAt, new Date(Date.now() - STALE_WEB_MS))),
        ),
      ),
    )
    .limit(3);
  return rows.map((r) => r.id);
}

/** Toma las búsquedas que esperan la parte de Telegram (las marca "running" para que otro radar no las repita). */
export async function claimTelegramHunts(db: Database): Promise<{ id: string; store: string; extra: string | null }[]> {
  const rows = await db
    .select({ id: schema.couponHunts.id, store: schema.couponHunts.store, extra: schema.couponHunts.extra })
    .from(schema.couponHunts)
    .where(and(eq(schema.couponHunts.telegramStatus, "pending"), gte(schema.couponHunts.createdAt, new Date(Date.now() - MAX_AGE_MS))))
    .orderBy(schema.couponHunts.createdAt)
    .limit(3);
  if (!rows.length) return [];
  const claimed = await db
    .update(schema.couponHunts)
    .set({ telegramStatus: "running", updatedAt: new Date() })
    .where(and(inArray(schema.couponHunts.id, rows.map((r) => r.id)), eq(schema.couponHunts.telegramStatus, "pending")))
    .returning({ id: schema.couponHunts.id });
  const ids = new Set(claimed.map((c) => c.id));
  return rows.filter((r) => ids.has(r.id));
}

/** Mensaje encontrado en Telegram por la cuenta dedicada. */
export interface TelegramHit {
  chatTitle: string;
  handle?: string;
  messageId: number;
  date: Date;
  text: string;
  /** Respuestas en el hilo del mensaje ("me funcionó", "ya no sirve"), si se leyeron. */
  replies?: string[];
}

const WORKED_RE = /(me\s+|nos\s+)?(funcion[oó]|sirvi[oó]|aplic[oó]|tom[oó]|pas[oó])(?!\s+no)|s[ií]\s+funciona|funciona\s*(perfecto|bien|!|$)/i;

/** Convierte los mensajes de Telegram en candidatos y los suma a la búsqueda. */
export async function finishTelegramHunt(db: Database, id: string, store: string, hits: TelegramHit[], note?: string): Promise<number> {
  const out: HuntCandidate[] = [];
  for (const h of hits) {
    for (const k of extractCoupons(h.text)) {
      const replies = (h.replies ?? []).map((r) => foldText(r));
      const dead = couponLooksDead(h.text, k.code) || replies.some((r) => couponLooksDead(r, k.code) && !WORKED_RE.test(r));
      const worked = !dead && replies.some((r) => WORKED_RE.test(r) && !couponLooksDead(r, k.code));
      out.push({
        code: k.code,
        store: detectStore(h.text) ?? (store || undefined),
        benefit: k.benefit,
        minPurchase: k.minPurchase,
        source: {
          kind: "telegram" as HuntSourceKind,
          title: h.chatTitle.slice(0, 60),
          url: linkOf(h.handle ?? null, h.messageId),
          date: dateOf(h.date),
          quote: lineWith(h.text, k.code),
          works: dead ? false : worked ? true : null,
        },
      });
    }
  }
  const kept = keepStore(out, store);
  await append(db, id, kept, note ?? `Telegram (cuenta dedicada): ${kept.length ? `${new Set(kept.map((c) => c.code)).size} códigos en ${new Set(hits.map((h) => h.chatTitle)).size} chats` : "nada nuevo"}`, {
    telegramStatus: "done",
  });
  return kept.length;
}

export async function failTelegramHunt(db: Database, id: string, why: string): Promise<void> {
  await append(db, id, [], `Telegram: ${why}`, { telegramStatus: why.startsWith("sin ") ? "skipped" : "error" });
}
