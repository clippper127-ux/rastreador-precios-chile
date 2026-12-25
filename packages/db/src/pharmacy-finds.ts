import {
  askLlmJson,
  bannerPrompt,
  FONASA_URL,
  foldText,
  isPharmacyTip,
  medicineWords,
  messageSnippet,
  parseBanner,
  parseFonasa,
  type BannerDeal,
  type FonasaRow,
} from "@rastreador/core";
import { and, desc, eq, gte, isNull, lt, or, sql } from "drizzle-orm";
import type { Database } from "./client";
import { mimeOf, visionProviders } from "./image-reader";
import { originalMessageUrl } from "./radar";
import * as schema from "./schema";
import { storeFetch } from "./store-search";

/*
 * Descuentos que se muestran al buscar un remedio. Las portadas las lee apps/worker/src/pharmacy-fronts-once.ts (Salcobrand
 * solo responde a un navegador) y quedan en pharmacy_banners; la lista Fonasa la pide la web y la guarda unas horas.
 */

/** Precios Fonasa de Ahumada. Falla si la página no trae la lista, para no guardar una lista vacía. */
export async function loadFonasa(): Promise<FonasaRow[]> {
  const res = await storeFetch(FONASA_URL);
  if (!res.ok) throw new Error(`Fonasa: HTTP ${res.status}`);
  const rows = parseFonasa(await res.text());
  if (!rows.length) throw new Error("Fonasa: la página cambió de formato");
  return rows;
}

const b = schema.pharmacyBanners;

/**
 * Anota lo que está publicado ahora en la portada de una farmacia y devuelve las imágenes que falta leer. `known`: lo que
 * ya viene leído (páginas que escriben sus descuentos como texto).
 */
export async function savePharmacyFront(db: Database, pharmacy: string, urls: string[], known: { url: string; deals: BannerDeal[] }[] = []): Promise<string[]> {
  const seenAt = new Date();
  const rows = [...urls.map((url) => ({ url, pharmacy, seenAt, deals: null as BannerDeal[] | null })), ...known.map((k) => ({ ...k, pharmacy, seenAt }))];
  if (!rows.length) return [];
  await db
    .insert(b)
    .values(rows)
    .onConflictDoUpdate({ target: b.url, set: { seenAt, deals: sql`coalesce(excluded.deals, ${b.deals})` } });
  await db.delete(b).where(and(eq(b.pharmacy, pharmacy), lt(b.seenAt, new Date(Date.now() - 30 * 86_400_000))));
  const todo = await db.select({ url: b.url, tries: b.tries }).from(b).where(and(eq(b.pharmacy, pharmacy), eq(b.seenAt, seenAt), isNull(b.deals)));
  const tries = new Map(todo.map((r) => [r.url, r.tries]));
  // Las que ya fallaron van al final: una imagen ilegible no puede tapar a las demás.
  return urls.filter((u) => tries.has(u)).sort((x, y) => tries.get(x)! - tries.get(y)!);
}

export async function saveBannerDeals(db: Database, url: string, deals: BannerDeal[] | undefined): Promise<void> {
  await db.update(b).set({ tries: sql`${b.tries} + 1`, ...(deals && { deals }) }).where(eq(b.url, url));
}

/** Descuentos en remedios publicados en la última revisión de cada farmacia (de hace a lo más un día y medio). */
export async function currentBannerDeals(db: Database): Promise<{ pharmacy: string; deals: BannerDeal[] }[]> {
  const last = db
    .select({ pharmacy: b.pharmacy, at: sql<Date>`max(${b.seenAt})`.as("at") })
    .from(b)
    .where(gte(b.seenAt, sql`now() - interval '36 hours'`))
    .groupBy(b.pharmacy)
    .as("last");
  const rows = await db
    .select({ pharmacy: b.pharmacy, deals: b.deals })
    .from(b)
    .innerJoin(last, and(eq(last.pharmacy, b.pharmacy), eq(last.at, b.seenAt)))
    .where(sql`jsonb_array_length(coalesce(${b.deals}, '[]'::jsonb)) > 0`);
  return rows as { pharmacy: string; deals: BannerDeal[] }[];
}

/** Lee un banner con la IA. Falla si no se pudo leer (para reintentar después); [] si no anuncia descuentos en remedios. */
export async function readBanner(db: Database, bytes: Buffer, today: string): Promise<BannerDeal[]> {
  const mime = mimeOf(bytes);
  if (!mime || bytes.length > 4_000_000) return [];
  let why = "sin IA que lea imágenes";
  const answer = await askLlmJson(bannerPrompt(today), "Lee este banner.", {
    providers: await visionProviders(db),
    maxTokens: 700,
    image: { data: bytes.toString("base64"), mime },
    onError: (e) => (why = e),
  });
  if (!answer) throw new Error(`Banner sin leer: ${why.slice(0, 120)}`);
  return parseBanner(answer.json, today);
}

export interface TelegramFind {
  text: string;
  store?: string;
  price?: number;
  before?: number;
  at: string;
  url?: string;
  channel?: string;
}

const plain = (col: unknown) => sql`translate(lower(${col}), 'áéíóúüñ', 'aeiouun')`;

/**
 * Lo publicado en los canales y grupos que sigue la persona: ofertas del remedio (2 semanas) y comentarios sobre
 * descuentos de farmacias (1 semana). Solo se baja un trozo de cada mensaje.
 */
export async function telegramFinds(db: Database, userId: string, query: string): Promise<{ offers: TelegramFind[]; tips: TelegramFind[] }> {
  const p = schema.dealPosts;
  const c = schema.dealChannels;
  const words = medicineWords(query);
  if (!words.length) return { offers: [], tips: [] };
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000);
  const name = plain(sql`coalesce(${p.title}, ${p.text})`);
  // Las palabras son solo a-z y 0-9. Una letra menos al final: "losartan" = "losartán", "omeprazole" = "omeprazol".
  const isIt = and(...words.map((w) => sql`${name} ~ ${`\\m${w.length > 5 ? w.slice(0, -1) : w}`}`));
  const isTip = and(gte(p.postedAt, ago(7)), sql`length(${p.text}) <= 700`, sql`${plain(p.text)} ~ '(farmacia|ahumada|cruz ?verde|salcobrand|\\mmeki\\M)'`, sql`${plain(p.text)} ~ '(%|dcto|dscto|descuento|cupon|codigo|rutpay|fonasa|[0-9] ?(mil|lucas))'`, sql`${p.priceNow} is null`);
  const rows = await db
    .select({
      text: sql<string>`left(${p.text}, 700)`,
      title: p.title,
      store: p.store,
      price: p.priceNow,
      before: p.priceBefore,
      at: p.postedAt,
      externalId: p.externalId,
      handle: c.handle,
      chatId: c.chatId,
      channel: c.title,
      hit: sql<boolean>`${isIt}`,
    })
    .from(p)
    .innerJoin(c, eq(c.id, p.channelId))
    .innerJoin(schema.dealSubscriptions, and(eq(schema.dealSubscriptions.channelId, c.id), eq(schema.dealSubscriptions.userId, userId), eq(schema.dealSubscriptions.enabled, true)))
    .where(and(gte(p.postedAt, ago(14)), or(isIt, isTip)))
    .orderBy(desc(p.postedAt))
    .limit(40);
  const seen = new Set<string>();
  const pick = (hit: boolean, max: number) =>
    rows
      .filter((r) => (hit ? r.hit && r.price : !r.hit && isPharmacyTip(r.text)))
      .flatMap((r): TelegramFind[] => {
        const text = hit && r.title ? r.title : messageSnippet(r.text);
        const key = `${foldText(text)}|${r.price}`;
        if (text.length < 8 || seen.has(key)) return [];
        seen.add(key);
        const url = originalMessageUrl(r, r.externalId);
        return [{ text, at: r.at.toISOString(), ...(r.store && { store: r.store }), ...(r.price && { price: r.price }), ...(r.before && r.price && r.before > r.price && { before: r.before }), ...(url && { url }), ...(r.channel && { channel: r.channel }) }];
      })
      .slice(0, max);
  return { offers: pick(true, 5), tips: pick(false, 4) };
}
