import { analyzeDealText, askLlmJson, IMAGE_PROMPT, imageDealText, llmProviders, parseImageDeal, type LlmProvider } from "@rastreador/core";
import { and, eq, gte, isNotNull, isNull, sql } from "drizzle-orm";
import { markAiKey, storedAiProviders } from "./ai-keys";
import type { Database } from "./client";
import { cardColumns, savePrices } from "./prices";
import { matchPosts } from "./radar";
import * as schema from "./schema";

/*
 * Ofertas publicadas como imagen en CANALES de Telegram (el mensaje trae solo un link; producto y precio están
 * en la foto). La IA lee la foto y lo leído se agrega al texto del mensaje, así el resto del radar (filtros,
 * regla contra precios inflados, palabras clave) funciona igual.
 * - Solo canales: en los grupos la gente sube fotos personales, que no se mandan a ninguna IA.
 * - Solo mensajes con foto y SIN precio en el texto, de las últimas 6 h, de canales con alguien con la IA activa.
 * - Topes para no gastar el límite gratis: 8 fotos por pasada y 150 por día.
 */

const PER_PASS = 8;
const DAILY_CAP = 150;
const WINDOW_MS = 6 * 3_600_000;
const MAX_BYTES = 4_000_000;
/** Modelos compatibles con OpenAI que aceptan imágenes (por nombre). */
const VISION_MODEL = /vision|[-_/]vl\b|vl-|pixtral|llama-4|scout|maverick|gemma-3|gemini|gpt-4o|gpt-4\.1|gpt-5|mistral-(small|medium)-(2[5-9]|latest)|qwen.*vl/i;

/** Descarga la foto de un mensaje de un chat leído con la cuenta dedicada (Telegram). */
export type PhotoDownload = (chatId: number, messageId: number) => Promise<Buffer | undefined>;

/** El modelo gratis de Groq que lee imágenes (unas 2 por minuto). */
const GROQ_VISION = "qwen/qwen3.8-27b";

/** IAs que leen imágenes: Gemini, modelos con visión y Groq, cambiando su modelo de texto por el que ve imágenes. */
export async function visionProviders(db: Database): Promise<LlmProvider[]> {
  const stored = await storedAiProviders(db).catch(() => []);
  return [...llmProviders(), ...stored].flatMap((p): LlmProvider[] => {
    if (p.kind === "gemini" || VISION_MODEL.test(p.model)) return [p];
    return p.url.startsWith("https://api.groq.com/") ? [{ ...p, model: GROQ_VISION }] : [];
  });
}

export function mimeOf(b: Buffer): string | undefined {
  if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
  if (b[0] === 0x89 && b[1] === 0x50) return "image/png";
  if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return undefined;
}

async function fetchPhoto(url: string): Promise<Buffer | undefined> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return undefined;
    const b = Buffer.from(await res.arrayBuffer());
    return b.length <= MAX_BYTES ? b : undefined;
  } catch {
    return undefined;
  }
}

export async function readPostImages(
  db: Database,
  opts: { download?: PhotoDownload; providers?: LlmProvider[]; fetchImpl?: typeof fetch; log?: (msg: string) => void } = {},
): Promise<{ read: number; offers: number }> {
  const stored = opts.providers ? [] : await storedAiProviders(db).catch(() => []);
  // Solo IAs que leen imágenes: Gemini y modelos con visión (gpt-oss de Groq no: responde error y gasta una llamada).
  const providers = (opts.providers ?? [...llmProviders(), ...stored]).filter((p) => p.kind === "gemini" || VISION_MODEL.test(p.model));
  if (!providers.length) return { read: 0, offers: 0 };

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const [done] = (await db.execute(
    sql`select count(*)::int as n from deal_posts where image_read_at >= ${today.toISOString()}::timestamptz`,
  )) as unknown as { n: number }[];
  const budget = Math.min(PER_PASS, DAILY_CAP - (done?.n ?? 0));
  if (budget <= 0) return { read: 0, offers: 0 };

  const posts = await db
    .selectDistinct({
      id: schema.dealPosts.id,
      text: schema.dealPosts.text,
      photo: schema.dealPosts.photo,
      externalId: schema.dealPosts.externalId,
      chatId: schema.dealChannels.chatId,
      postedAt: schema.dealPosts.postedAt,
      previewTitle: schema.dealPosts.previewTitle,
      links: schema.dealPosts.links,
      storeLinks: schema.dealPosts.storeLinks,
    })
    .from(schema.dealPosts)
    .innerJoin(schema.dealChannels, eq(schema.dealChannels.id, schema.dealPosts.channelId))
    .innerJoin(schema.dealSubscriptions, eq(schema.dealSubscriptions.channelId, schema.dealChannels.id))
    .innerJoin(schema.profiles, eq(schema.profiles.id, schema.dealSubscriptions.userId))
    .where(
      and(
        eq(schema.dealChannels.kind, "channel"),
        isNotNull(schema.dealPosts.photo),
        isNull(schema.dealPosts.imageReadAt),
        gte(schema.dealPosts.postedAt, new Date(Date.now() - WINDOW_MS)),
        sql`coalesce(array_length(${schema.dealPosts.prices}, 1), 0) = 0`,
        eq(schema.dealSubscriptions.enabled, true),
        eq(schema.profiles.pauseAi, false),
        eq(schema.profiles.pauseRadar, false),
      ),
    )
    .orderBy(sql`${schema.dealPosts.postedAt} desc`)
    .limit(budget);

  let read = 0;
  let offers = 0;
  for (const p of posts) {
    // Se marca como leída aunque falle la descarga o la IA: no se reintenta en bucle (gasta el límite gratis).
    await db.update(schema.dealPosts).set({ imageReadAt: new Date() }).where(eq(schema.dealPosts.id, p.id));
    const bytes = p.photo?.startsWith("https://")
      ? await fetchPhoto(p.photo)
      : p.photo === "tg" && p.chatId != null && opts.download
        ? await opts.download(p.chatId, p.externalId)
        : undefined;
    const mime = bytes ? mimeOf(bytes) : undefined;
    if (!bytes || !mime || bytes.length > MAX_BYTES) continue;
    read++;
    const answer = await askLlmJson(IMAGE_PROMPT, `Texto del mensaje (puede estar vacío o ser solo un link): ${p.text.slice(0, 300)}`, {
      providers,
      fetchImpl: opts.fetchImpl,
      maxTokens: 400,
      image: { data: bytes.toString("base64"), mime },
      onError: (e) => {
        const k = (providers.find((x) => e.startsWith(`${x.name}:`)) as Partial<(typeof stored)[number]> | undefined)?.keyId;
        if (k && !/image|vision|multimodal|content.*type|unsupported/i.test(e)) void markAiKey(db, k, e);
      },
    });
    const deal = answer ? parseImageDeal(answer.json) : null;
    if (!deal) continue;
    offers++;
    const text = `${p.text.trim()}\n\n${imageDealText(deal)}`.trim();
    const a = analyzeDealText(text);
    await db
      .update(schema.dealPosts)
      .set({ text, prices: a.prices, discountPct: a.discountPct ?? null, flags: a.flags, ...cardColumns({ ...p, text }) })
      .where(eq(schema.dealPosts.id, p.id));
    await savePrices(db, [{ ...p, text }]).catch(() => 0);
    opts.log?.(`imagen leída (${answer!.provider.name}): ${deal.product.slice(0, 50)} ${deal.now}`);
  }
  // Con el texto nuevo, las palabras clave de cada persona pueden coincidir (las destacadas se calculan después).
  if (offers) await matchPosts(db, posts.map((p) => p.id));
  return { read, offers };
}
