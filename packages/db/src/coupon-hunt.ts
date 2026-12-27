import {
  BENEFIT_SOURCES,
  benefitDetail,
  HUNT_ANGLES,
  anonymize,
  askLlmJson,
  askWebSearch,
  chileToday,
  couponLooksDead,
  detectStore,
  onlyAsBrand,
  withoutBrands,
  extractBankPromos,
  extractBins,
  extractCoupons,
  extractJson,
  extractPrompt,
  foldText,
  isLooseBin,
  isPromo,
  looseBins,
  huntPrompt,
  huntQueries,
  huntTarget,
  llmProviders,
  mergeHunt,
  mergePromos,
  NO_BANK,
  officialFirst,
  parseHuntAnswer,
  pagesText,
  parsePromoAnswer,
  postUrl,
  tavilyFromEnv,
  tavilySearch,
  verifyPrompt,
  webSearchProviders,
  type HuntCandidate,
  type HuntItem,
  type HuntPromoCandidate,
  type HuntSourceKind,
  type LlmProvider,
  type WebSource,
} from "@rastreador/core";
import { and, desc, eq, gte, inArray, lt, ne, notInArray, or, sql, type AnyColumn } from "drizzle-orm";
import { markAiKey, storedAiProviders, storedSearchProviders } from "./ai-keys";
import type { Database } from "./client";
import * as schema from "./schema";
import { takeRateLimit } from "./rate-limit";
import { robotsAllow, safeFetch } from "./sites";

/*
 * Buscador profundo de cupones (Cupones → Buscador). Tres partes, que se van sumando a la misma búsqueda:
 * 1. Internet, con IAs que buscan en la web desde su API oficial (Gemini con Google Search, Groq compound):
 *    un "frente" por tipo de fuente (sitio oficial, redes, foros, bancos, Telegram público, sitios de cupones)
 *    y después una segunda vuelta que revisa si los códigos encontrados siguen funcionando hoy.
 * También se leen las páginas de beneficios de los bancos (searchBankBenefits), sin IA.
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

export async function createHunt(
  db: Database,
  userId: string,
  store: string,
  extra?: string,
  /** notify: avisar por Telegram al terminar. auto: la pidió la búsqueda diaria. */
  opts: { notify?: boolean; auto?: boolean } = {},
): Promise<string> {
  // Limpieza: las búsquedas se guardan 30 días.
  await db.delete(schema.couponHunts).where(lt(schema.couponHunts.createdAt, new Date(Date.now() - 30 * 86_400_000)));
  const [row] = await db
    .insert(schema.couponHunts)
    .values({ userId, store: store.trim().slice(0, 40), extra: extra?.trim().slice(0, 60) || null, ...opts })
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
async function append(db: Database, id: string, candidates: HuntItem[], text?: string, set: Partial<typeof schema.couponHunts.$inferInsert> = {}) {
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

const linkOf = (handle: string | null, externalId: number | null | undefined) => (handle && externalId ? postUrl(handle, externalId) : undefined);
/** Odum es una página web, no un canal de Telegram. */
const kindOf = (url?: string): HuntSourceKind => (url?.startsWith("https://odum.cl/") ? "web" : "telegram");
const dateOf = (d: Date) => chileToday(d);
const lineWith = (text: string, code: string) =>
  anonymize(text.split(/\n+/).find((l) => l.toUpperCase().includes(code)) ?? text)
    .replace(/\s+/g, " ")
    .slice(0, 240);

/** Cupones del Radar (todos los canales y grupos) que calzan con la tienda/búsqueda, últimos `days` días. */
export async function searchRadar(db: Database, store: string, extra?: string, days = 30): Promise<HuntItem[]> {
  const since = new Date(Date.now() - days * 86_400_000);
  const terms = [store, extra].map((t) => t?.trim()).filter((t): t is string => !!t && t.length >= 2);
  const like = (col: AnyColumn) => (terms.length ? or(...terms.map((t) => sql`${col} ilike ${`%${t}%`}`)) : undefined);
  const out: HuntItem[] = [];

  const coupons = await db
    .select({ c: schema.dealCoupons, ch: schema.dealChannels, post: { externalId: schema.dealPosts.externalId, text: schema.dealPosts.text } })
    .from(schema.dealCoupons)
    .innerJoin(schema.dealChannels, eq(schema.dealChannels.id, schema.dealCoupons.channelId))
    .leftJoin(schema.dealPosts, eq(schema.dealPosts.id, schema.dealCoupons.postId))
    .where(and(gte(schema.dealCoupons.lastSeenAt, since), terms.length ? or(like(schema.dealCoupons.store), like(schema.dealCoupons.benefit), like(schema.dealPosts.text)) : undefined))
    .orderBy(desc(schema.dealCoupons.lastSeenAt))
    .limit(150);
  // "L'Oréal Paris" calza con "paris" en la base, pero no es de esa tienda.
  const brandOnly = (text: string) => !!store && onlyAsBrand(text, store);
  for (const { c, ch, post } of coupons) {
    if (brandOnly(`${c.store ?? ""} ${c.benefit ?? ""} ${post?.text ?? ""}`)) continue;
    out.push({
      code: c.code,
      store: c.store ?? (store || undefined),
      benefit: c.benefit ?? undefined,
      minPurchase: c.minPurchase ?? undefined,
      source: {
        kind: kindOf(linkOf(ch.handle, post?.externalId)),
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
    if (brandOnly(p.text)) continue;
    for (const k of extractCoupons(p.text)) {
      out.push({
        code: k.code,
        store: detectStore(p.text, p.links) ?? (store || undefined),
        benefit: k.benefit,
        minPurchase: k.minPurchase,
        source: {
          kind: kindOf(linkOf(ch.handle, p.externalId)),
          title: ch.title ?? ch.handle ?? "Telegram",
          url: linkOf(ch.handle, p.externalId),
          date: dateOf(p.postedAt),
          quote: lineWith(p.text, k.code),
          works: couponLooksDead(p.text, k.code) ? false : null,
        },
      });
    }
  }

  // Campañas con tarjetas y bancos publicadas en los canales y grupos (últimos 14 días: duran poco).
  const promoSince = new Date(Date.now() - Math.min(days, 14) * 86_400_000);
  const promoPosts = await db
    .select({ p: { externalId: schema.dealPosts.externalId, text: schema.dealPosts.text, postedAt: schema.dealPosts.postedAt, links: schema.dealPosts.links }, ch: schema.dealChannels })
    .from(schema.dealPosts)
    .innerJoin(schema.dealChannels, eq(schema.dealChannels.id, schema.dealPosts.channelId))
    .where(and(gte(schema.dealPosts.postedAt, promoSince), sql`${schema.dealPosts.text} ~* '(tarjeta|banco|cuotas|cashback|cmr|mach|tenpo|bin|empiecen|comiencen)'`, like(schema.dealPosts.text)))
    .orderBy(desc(schema.dealPosts.postedAt))
    .limit(200);
  for (const { p, ch } of promoPosts) if (!brandOnly(p.text)) out.push(...promosFrom(p.text, ch.title ?? ch.handle ?? "Telegram", linkOf(ch.handle, p.externalId), p.postedAt, store, p.links));

  // BIN de descuentos bancarios ya guardados por el Radar (30 días).
  const bins = await db
    .select({ b: schema.dealBins, ch: schema.dealChannels, post: { externalId: schema.dealPosts.externalId } })
    .from(schema.dealBins)
    .innerJoin(schema.dealChannels, eq(schema.dealChannels.id, schema.dealBins.channelId))
    .leftJoin(schema.dealPosts, eq(schema.dealPosts.id, schema.dealBins.postId))
    // El BIN es del banco: sirve aunque lo hayan pedido para otra tienda.
    .where(gte(schema.dealBins.lastSeenAt, since))
    .orderBy(desc(schema.dealBins.lastSeenAt))
    .limit(100);
  for (const { b, ch, post } of bins) {
    const benefit = b.benefit ?? "Descuento bancario";
    // El BIN es del banco. Solo es una campaña de esta tienda si lo compartieron para ella.
    const here = store ? b.stores.find((s) => sameStore(s, store)) : b.stores[0];
    out.push({
      type: "campana",
      bank: b.bank ?? NO_BANK,
      bins: [b.bin],
      ...(here ? { store: here } : { loose: true, sharedFor: b.stores[0] }),
      benefit,
      source: { kind: "telegram", title: (ch.title ?? ch.handle ?? "Telegram").slice(0, 60), url: linkOf(ch.handle, post?.externalId), date: dateOf(b.lastSeenAt), quote: benefit, works: null },
    });
  }
  return keepStore(out, store);
}

/** La tienda buscada, si el mensaje la nombra ("CMR" haría creer que es Falabella aunque diga "en Paris"). */
function storeIn(text: string, store: string): string | undefined {
  const want = foldText(store).trim();
  return want.length >= 3 && withoutBrands(text).includes(want) ? store : undefined;
}

function promosFrom(text: string, title: string, url: string | undefined, date: Date, store: string, links: string[] = []): HuntPromoCandidate[] {
  const where = storeIn(text, store) ?? detectStore(text, links) ?? (store || undefined);
  const source = (quote: string) => ({ kind: kindOf(url), title: title.slice(0, 60), url, date: dateOf(date), quote: anonymize(quote), works: null });
  const bins = extractBins(text);
  const promos: HuntPromoCandidate[] = extractBankPromos(text).map((b) => ({
    type: "campana" as const,
    bank: b.bank,
    // BIN del mismo banco (o sin banco nombrado en su línea).
    bins: bins.filter((x) => !x.bank || x.bank === b.bank).map((x) => x.bin),
    store: where,
    benefit: anonymize(b.benefit),
    source: source(b.benefit),
  }));
  // BIN publicados sin una línea de campaña reconocible: igual se guardan como campaña de ese banco.
  const loose = bins.filter((x) => !promos.some((p) => p.bins?.includes(x.bin)));
  const byBank = new Map<string, typeof loose>();
  for (const x of loose) byBank.set(x.bank ?? NO_BANK, [...(byBank.get(x.bank ?? NO_BANK) ?? []), x]);
  for (const [bank, list] of byBank) {
    const benefit = list.find((x) => x.benefit)?.benefit ?? "Descuento bancario";
    promos.push({ type: "campana", bank, bins: list.map((x) => x.bin), store: where, benefit: anonymize(benefit), source: source(benefit) });
  }
  return promos;
}

function radarSummary(items: HuntItem[]): string {
  const codes = new Set(items.filter((x): x is HuntCandidate => !isPromo(x)).map((c) => c.code)).size;
  const promos = items.filter(isPromo).filter((p) => !isLooseBin(p)).length;
  const numbers = looseBins(items).reduce((n, b) => n + b.bins.length, 0);
  if (!codes && !promos && !numbers) return "nada en los últimos 30 días";
  return `${[codes && `${codes} códigos`, promos && `${promos} campañas`, numbers && `${numbers} números de tarjetas`].filter(Boolean).join(", ")} en tus canales y grupos`;
}

/** Si se buscó una tienda, descarta los cupones que dicen ser de otra. */
function sameStore(a: string, b: string): boolean {
  const [x, y] = [a, b].map((s) => foldText(s).replace(/[^a-z0-9]/g, "")) as [string, string];
  return !!x && !!y && (x.includes(y) || y.includes(x));
}

function keepStore<T extends HuntItem>(list: T[], store: string): T[] {
  const want = foldText(store).replace(/[^a-z0-9]/g, "");
  if (!want) return list;
  return list.filter((c) => {
    // Se buscó Paris y dice "L'Oréal Paris" (o al revés): es la marca, no la tienda.
    if (c.store && (onlyAsBrand(c.store, store) || onlyAsBrand(store, c.store))) return false;
    const s = c.store ? foldText(c.store).replace(/[^a-z0-9]/g, "") : "";
    return !s || s.includes(want) || want.includes(s);
  });
}

// ─── Descuentos con tarjeta, desde los bancos ────────────────────────────────

/** Lee las páginas de beneficios (sin IA, ~2 s). Una línea por página en "Dónde buscamos". */
export async function searchBankBenefits(store: string, read: typeof safeFetch = safeFetch): Promise<{ items: HuntPromoCandidate[]; log: string[] }> {
  const today = chileToday();
  const pages = await Promise.all(
    BENEFIT_SOURCES.map(async (source) => {
      try {
        const found = await Promise.all(
          source.urls(store).map(async (url) => {
            if (!(await robotsAllow(new URL(url)))) throw new Error("robots.txt no lo permite");
            const res = await read(url);
            const html = res.ok ? await res.text() : "";
            if (!source.ready.test(html)) throw new Error(`respuesta ${res.status} sin beneficios`);
            return source.parse(html, store, today);
          }),
        );
        return { source, items: found.flat() };
      } catch (e) {
        console.warn(`[cupones] ${source.label}: ${(e as Error).message}`);
        return { source, items: undefined };
      }
    }),
  );
  const complete = pages.filter((p) => p.items && p.source.complete).map((p) => p.source.bank!);
  const items = officialFirst(pages.flatMap((p) => p.items ?? []), complete);
  // La ficha de cada uno dice en qué aplica ("40% en Palumbo" es solo para servicios). Si no se puede leer, queda sin decirlo.
  const urls = [...new Set(items.map((p) => p.source.url).filter((u): u is string => !!u))].slice(0, 10);
  const details = new Map(
    await Promise.all(
      urls.map(async (url): Promise<[string, string | undefined]> => {
        try {
          if (!(await robotsAllow(new URL(url)))) return [url, undefined];
          const res = await read(url);
          return [url, res.ok ? benefitDetail(await res.text(), url) : undefined];
        } catch {
          return [url, undefined];
        }
      }),
    ),
  );
  return {
    items: items.map((p) => {
      const detail = details.get(p.source.url ?? "");
      // Con la ficha a la vista sobra el "Mira en su página…".
      return detail ? { ...p, detail, conditions: p.conditions?.replace(/( · )?Mira en su página.*$/, "") || undefined } : p;
    }),
    log: pages.map((p) => `${p.source.label}: ${p.items ? (p.items.length ? `${p.items.length} ${p.items.length === 1 ? "campaña" : "campañas"}` : "nada") : "no se pudo leer"}`),
  };
}

// ─── 1. Internet ─────────────────────────────────────────────────────────────

/** Una respuesta de un frente: el JSON de la IA y las páginas que se leyeron (para comprobar los códigos). */
interface AngleAnswer {
  json: unknown;
  pages: (WebSource & { published?: string })[];
  via: string;
}

/** IAs para EXTRAER datos de páginas ya leídas (sin buscar): las del .env y las de Ajustes. */
async function extractorProviders(db: Database): Promise<(LlmProvider & { keyId?: string })[]> {
  const stored = await storedAiProviders(db).catch(() => []);
  const env = llmProviders();
  return [...env, ...stored.filter((s) => !env.some((e) => e.id === s.id && e.key === s.key))];
}

/** Buscador de internet: Tavily del .env o de Ajustes. */
async function searchEngines(db: Database): Promise<(LlmProvider & { keyId?: string })[]> {
  const env = tavilyFromEnv();
  const stored = await storedSearchProviders(db).catch(() => []);
  return [...(env ? [env] : []), ...stored.filter((s) => s.key !== env?.key)];
}

/** Completa la fecha de cada fuente con la de su página (si la IA no la puso). */
function withPageDates<T extends HuntItem>(items: T[], pages: AngleAnswer["pages"]): T[] {
  for (const it of items) {
    if (it.source.date || !it.source.url) continue;
    const page = pages.find((p) => p.url === it.source.url);
    if (page?.published) it.source.date = page.published;
  }
  return items;
}

/**
 * Corre la parte de internet. Camino principal: Tavily busca y lee las páginas, y una IA (Gemini, Groq...) solo
 * EXTRAE de ese texto (un código entra solo si aparece en la página). Respaldo, si no hay Tavily o se agotó:
 * IAs que buscan solas (Groq gpt-oss con browser_search, Gemini con Google Search).
 * `ifNoAi`: qué hacer si no hay con qué buscar ("wait" = dejarla para el radar; "skip" = saltarla).
 * `budgetMs`: tiempo total disponible; lo que no alcance lo termina el radar.
 */
export async function runWebHunt(
  db: Database,
  id: string,
  opts: {
    ifNoAi: "wait" | "skip";
    budgetMs: number;
    fetchImpl?: typeof fetch;
    providers?: (LlmProvider & { keyId?: string })[];
    engines?: (LlmProvider & { keyId?: string })[];
    extractors?: (LlmProvider & { keyId?: string })[];
    /** Para probar sin salir a internet. */
    bankBenefits?: typeof searchBankBenefits;
  },
): Promise<void> {
  const started = Date.now();
  const hunt = await db.query.couponHunts.findFirst({ where: eq(schema.couponHunts.id, id) });
  if (!hunt) return;
  const today = chileToday();

  // El Radar primero: es instantáneo.
  if (!hunt.log || !(hunt.log as HuntLogLine[]).some((l) => l.text.startsWith("Radar:"))) {
    const radar = await searchRadar(db, hunt.store, hunt.extra ?? undefined).catch(() => []);
    await append(db, id, radar, `Radar: ${radarSummary(radar)}`);
    // Los bancos se leen una vez por búsqueda, junto con el Radar: no dependen de la IA ni de su cuota.
    if (hunt.store.trim()) {
      const banks = await (opts.bankBenefits ?? searchBankBenefits)(hunt.store).catch(() => ({ items: [], log: [] }));
      for (const [i, line] of banks.log.entries()) await append(db, id, i ? [] : banks.items, line);
    }
  }

  const providers = opts.providers ?? (await huntProviders(db));
  const engines = opts.engines ?? (await searchEngines(db));
  const extractors = engines.length ? (opts.extractors ?? (await extractorProviders(db))) : [];
  if (!providers.length && !(engines.length && extractors.length)) {
    await append(
      db,
      id,
      [],
      opts.ifNoAi === "wait"
        ? "Internet: la web no tiene con qué buscar; lo hace el radar en unos minutos."
        : "Internet: no hay buscador (Tavily en Ajustes) ni IA que busque en la web.",
      { webStatus: opts.ifNoAi === "wait" ? "pending" : "skipped" },
    );
    return;
  }
  await db.update(schema.couponHunts).set({ webStatus: "running", webStartedAt: new Date() }).where(eq(schema.couponHunts.id, id));

  const target = huntTarget(hunt.store, hunt.extra ?? undefined);
  const fetchImpl = opts.fetchImpl ?? fetch;
  const onError = (p: LlmProvider & { keyId?: string }, msg: string) => {
    console.warn(`[cupones] ${msg}`);
    // En Ajustes solo se anota si la CLAVE fue rechazada (401/403). Un modelo de búsqueda que no existe o el límite
    // del plan gratis no significan que la IA esté rota para lo demás (resúmenes, imágenes).
    if (p.keyId && /respondió 40[13]\b/.test(msg)) void markAiKey(db, p.keyId, msg);
  };
  const remaining = () => opts.budgetMs - (Date.now() - started);
  let anyOk = false;

  // Lo que se quedó sin cuota (429/432) en esta búsqueda: no se le vuelve a preguntar.
  const exhausted = new Set<LlmProvider>();
  const alive = (list: LlmProvider[]) => list.filter((p) => !exhausted.has(p));
  const failed = (p: LlmProvider & { keyId?: string }, m: string) => {
    if (/respondió 4(29|32)/.test(m)) exhausted.add(p);
    onError(p, m);
  };
  const canSearch = () => alive(providers).length > 0 || (alive(engines).length > 0 && alive(extractors).length > 0);

  /** Tavily: 2 búsquedas → páginas → la IA extrae. null si no se pudo (sin cuota, sin IA). */
  const viaTavily = async (prompt: string, queries: string[]): Promise<AngleAnswer | null> => {
    const engine = alive(engines)[0];
    if (!engine || !alive(extractors).length) return null;
    const pages: AngleAnswer["pages"] = [];
    for (const q of queries) {
      try {
        for (const pg of await tavilySearch(engine, q, { maxResults: 6, days: 60, fetchImpl, timeoutMs: Math.min(25_000, Math.max(8_000, remaining() - 10_000)) }))
          if (!pages.some((x) => x.url === pg.url)) pages.push(pg);
      } catch (e) {
        failed(engine, (e as Error).message);
        if (exhausted.has(engine)) return null;
      }
    }
    if (!pages.length) return { json: { cupones: [], campanas: [] }, pages, via: "Tavily" };
    const answer = await askLlmJson(prompt, pagesText(pages), {
      providers: alive(extractors),
      maxTokens: 3000,
      fetchImpl,
      onError: (msg) => {
        const p = extractors.find((x) => msg.startsWith(`${x.name}:`));
        if (p) failed(p, msg);
      },
    });
    return answer ? { json: answer.json, pages, via: `Tavily + ${answer.provider.name}` } : null;
  };

  /** Respaldo: la IA busca sola. */
  const viaAi = async (prompt: string, i: number): Promise<AngleAnswer | null> => {
    if (!alive(providers).length) return null;
    const answer = await askWebSearch(prompt, {
      providers: alive(providers),
      start: i,
      fetchImpl,
      timeoutMs: Math.max(15_000, Math.min(55_000, remaining() - 5_000)),
      onError: failed,
    });
    if (!answer) return null;
    try {
      return { json: extractJson(answer.text), pages: answer.sources, via: answer.provider.name };
    } catch {
      return { json: {}, pages: answer.sources, via: `${answer.provider.name} (sin JSON)` };
    }
  };

  const log0 = ((await db.query.couponHunts.findFirst({ where: eq(schema.couponHunts.id, id), columns: { log: true } }))?.log ?? []) as HuntLogLine[];
  // Si la búsqueda se retoma (la web se cortó por tiempo), se saltan los frentes ya hechos.
  const pending = HUNT_ANGLES.filter((a) => !log0.some((l) => l.text.startsWith(`${a.label}:`) && !l.text.includes("ninguna IA respondió")));
  if (pending.length < HUNT_ANGLES.length) anyOk = true;
  // De a 2 frentes a la vez: los planes gratis limitan cuántas consultas por minuto aceptan.
  let next = 0;
  const worker = async () => {
    while (next < pending.length) {
      if (remaining() < 20_000 || !canSearch()) return; // se retoma después (radar)
      const i = next++;
      const angle = pending[i]!;
      const answer =
        (await viaTavily(extractPrompt(angle, target, today), huntQueries(angle.id, hunt.store, hunt.extra ?? undefined, today))) ??
        (await viaAi(huntPrompt(angle, target, today), i));
      if (!answer) {
        await append(db, id, [], `${angle.label}: ninguna IA respondió`);
        continue;
      }
      anyOk = true;
      // Con páginas leídas por Tavily, el código tiene que estar en una de ellas (no basta la cita de la IA).
      const strict = answer.via.startsWith("Tavily");
      const found = withPageDates(
        keepStore(parseHuntAnswer(answer.json, angle.kind, today, { pages: answer.pages, defaultStore: hunt.store, requirePage: strict }), hunt.store),
        answer.pages,
      );
      const promos = angle.promos ? withPageDates(keepStore(parsePromoAnswer(answer.json, angle.kind, today, { defaultStore: hunt.store }), hunt.store), answer.pages) : [];
      const what = [found.length && `${found.length} códigos`, promos.length && `${promos.length} campañas`].filter(Boolean).join(" y ") || "nada";
      await append(db, id, [...found, ...promos], `${angle.label}: ${what} (${answer.via}, ${answer.pages.length} páginas)`);
    }
  };
  await Promise.all([worker(), worker()]);
  if (next < pending.length) {
    // No alcanzó el tiempo o se llegó al límite por minuto: la parte de internet queda "running" y el radar
    // termina los frentes que faltan unos minutos después (huntsNeedingWeb).
    await append(db, id, [], canSearch() ? "Internet: sigue en segundo plano (faltan frentes; los termina el radar)." : "Internet: se llegó al límite gratis por ahora; el radar reintenta en unos minutos.");
    return;
  }

  // Segunda vuelta: ¿siguen funcionando hoy? Solo los que no tienen confianza alta y no están vencidos.
  const fresh = await db.query.couponHunts.findFirst({ where: eq(schema.couponHunts.id, id), columns: { candidates: true } });
  const merged = mergeHunt((fresh?.candidates ?? []) as HuntItem[], today);
  const toCheck = merged.filter((c) => c.status !== "vencido" && c.confidence !== "alta").slice(0, 4);
  if (anyOk && toCheck.length && canSearch() && remaining() > 20_000) {
    const prompt = verifyPrompt(toCheck, today);
    const answer =
      (await viaTavily(`${prompt}\nUsa SOLO el texto de las páginas que te paso.`, toCheck.map((c) => `"${c.code}" ${c.store ?? hunt.store} cupón`))) ??
      (await viaAi(prompt, 1));
    const wanted = new Set(toCheck.map((c) => c.code));
    const found = answer
      ? withPageDates(
          parseHuntAnswer(answer.json, "web", today, { pages: answer.pages, defaultStore: hunt.store, requirePage: answer.via.startsWith("Tavily") }).filter((c) =>
            wanted.has(c.code),
          ),
          answer.pages,
        )
      : [];
    await append(db, id, found, `Revisión de vigencia: ${answer ? `${found.length} reportes sobre ${toCheck.length} códigos (${answer.via})` : "ninguna IA respondió"}`);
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
  const out: HuntItem[] = [];
  for (const h of hits) {
    if (store && onlyAsBrand(h.text, store)) continue;
    out.push(...promosFrom(h.text, h.chatTitle, linkOf(h.handle ?? null, h.messageId), h.date, store));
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
  await append(db, id, kept, note ?? `Telegram (cuenta dedicada): ${kept.length ? `${kept.length} hallazgos (códigos y campañas) en ${new Set(hits.map((h) => h.chatTitle)).size} chats` : "nada nuevo"}`, {
    telegramStatus: "done",
  });
  return kept.length;
}

export async function failTelegramHunt(db: Database, id: string, why: string): Promise<void> {
  await append(db, id, [], `Telegram: ${why}`, { telegramStatus: why.startsWith("sin ") ? "skipped" : "error" });
}

/** Búsquedas terminadas (internet y Telegram) que esperan su aviso. Las reserva: solo un radar avisa cada una. */
export async function claimFinishedHunts(db: Database) {
  const open = ["pending", "running"];
  return db
    .update(schema.couponHunts)
    .set({ notify: false })
    .where(
      and(
        eq(schema.couponHunts.notify, true),
        or(
          and(notInArray(schema.couponHunts.webStatus, open), notInArray(schema.couponHunts.telegramStatus, open)),
          // Si alguna parte quedó pegada, a las 3 h se avisa con lo que haya.
          lt(schema.couponHunts.createdAt, new Date(Date.now() - MAX_AGE_MS)),
        ),
      ),
    )
    .returning();
}

/** Códigos que ya salieron en otras búsquedas de la persona (30 días): en la búsqueda diaria no son novedad. */
export async function knownCodes(db: Database, userId: string, exceptId: string): Promise<Set<string>> {
  const rows = await db
    .select({ c: schema.couponHunts.candidates })
    .from(schema.couponHunts)
    .where(and(eq(schema.couponHunts.userId, userId), ne(schema.couponHunts.id, exceptId)));
  return new Set(rows.flatMap((r) => (r.c as HuntItem[]).filter((x): x is HuntCandidate => !isPromo(x)).map((x) => x.code)));
}

/**
 * Búsqueda diaria: una por persona al día, rotando entre las tiendas de lo que sigue (la que lleva más tiempo sin
 * buscarse). Una sola porque cada búsqueda gasta ~11 de las consultas mensuales gratis de Tavily.
 */
export async function queueDailyHunts(db: Database, now = new Date()): Promise<number> {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "America/Santiago", hour: "2-digit", hourCycle: "h23" }).format(now));
  if (hour < 10 || hour >= 21) return 0;
  const rows = (await db.execute(sql`
    select distinct on (p.id) p.id as user_id, s.name as store
    from profiles p
    join watches w on w.user_id = p.id and w.active
    join watch_listings wl on wl.watch_id = w.id and wl.enabled
    join listings l on l.id = wl.listing_id and l.status = 'active'
    join stores s on s.id = l.store_id
    left join lateral (
      select max(h.created_at) as at from coupon_hunts h where h.user_id = p.id and lower(h.store) = lower(s.name)
    ) last on true
    where p.telegram_chat_id is not null and p.auto_coupons and not p.pause_ai and not p.pause_alerts and not p.pause_radar
      and not exists (select 1 from coupon_hunts h where h.user_id = p.id and h.auto and h.created_at > ${now.toISOString()}::timestamptz - interval '20 hours')
    order by p.id, last.at asc nulls first, s.name
    limit 20
  `)) as unknown as { user_id: string; store: string }[];
  let queued = 0;
  for (const r of rows) {
    if (!(await takeRateLimit(db, `auto-hunt:${r.user_id}`, 1, 86_400))) continue;
    await createHunt(db, r.user_id, r.store, undefined, { notify: true, auto: true });
    queued++;
  }
  return queued;
}

/** Líneas para el aviso de una baja: el mejor cupón y la mejor campaña bancaria conocidos de esa tienda. */
export async function storeExtras(db: Database, userId: string, store: string): Promise<string[]> {
  const hunts = await db
    .select({ c: schema.couponHunts.candidates })
    .from(schema.couponHunts)
    .where(and(eq(schema.couponHunts.userId, userId), sql`lower(${schema.couponHunts.store}) = lower(${store})`, gte(schema.couponHunts.createdAt, new Date(Date.now() - 7 * 86_400_000))));
  const today = chileToday();
  const same = <T extends { store?: string }>(x: T) => !!x.store && foldText(x.store) === foldText(store);
  const items = [...hunts.flatMap((h) => h.c as HuntItem[]), ...(await searchRadar(db, store, undefined, 7))].filter(same);
  const coupon = mergeHunt(items, today).find((c) => c.status === "vigente" && c.confidence !== "baja");
  const promo = mergePromos(items, today).find((p) => p.status === "vigente" && p.confidence !== "baja" && !p.servicesOnly);
  const clip = (s: string) => (s.length > 90 ? `${s.slice(0, 89)}…` : s);
  return [
    coupon && `🎟️ Prueba el cupón ${coupon.code}${coupon.benefit ? ` (${clip(coupon.benefit)})` : ""}`,
    promo && `💳 ${promo.bank}: ${clip(promo.benefit)}${promo.applies ? ` (${promo.applies.toLowerCase()})` : ""}`,
  ].filter((x): x is string => !!x);
}
