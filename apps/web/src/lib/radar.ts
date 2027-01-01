import "server-only";
import { DEAL_CATEGORIES, dealCategories, llmAvailable, llmProviders } from "@rastreador/core";
import { listAiKeys } from "@rastreador/db/ai-keys";
import { productCoupons } from "@rastreador/db/product-coupons";
import { listRequests, requestText } from "@rastreador/db/requests";
import { recentSummaries } from "@rastreador/db/summaries";
import { blockedWord } from "@rastreador/core";
import { schema } from "@rastreador/db";
import { and, desc, eq, gte, inArray, like, or } from "drizzle-orm";
import { db } from "./db";

export interface RadarSource {
  id: string;
  kind: "channel" | "group";
  title: string;
  handle: string | null;
  enabled: boolean;
  lastCheckedAt: Date | null;
  lastError: string | null;
}

export interface RadarPost {
  id: number;
  channelTitle: string;
  channelHandle: string | null;
  externalId: number;
  postedAt: Date;
  text: string;
  storeLinks: { url: string; storeId: string; storeName: string }[];
  prices: number[];
  discountPct: number | null;
  flags: string[];
  reasons: string[] | null;
  categories: string[];
}

/** `source`: muestra solo los mensajes de esa fuente (si la persona la sigue). */
export async function getRadar(userId: string, source?: string) {
  const d = db();
  const week = new Date(Date.now() - 7 * 86_400_000);
  // Todo lo que no depende de tus canales se pide a la vez.
  const rest = Promise.all([
    d.query.profiles.findFirst({ where: eq(schema.profiles.id, userId) }),
    listAiKeys(d, userId),
    recentSummaries(d, userId),
    listRequests(d, userId),
    productCoupons(d, userId).catch(() => []),
    d.select({ id: schema.botState.id }).from(schema.botState).where(and(or(eq(schema.botState.id, "ai_ready"), like(schema.botState.id, "ai:%")), gte(schema.botState.updatedAt, week))),
  ]);
  rest.catch(() => {}); // Si falla, el error sale en el await de más abajo.
  const subs = await d
    .select({
      sub: { enabled: schema.dealSubscriptions.enabled },
      channel: {
        id: schema.dealChannels.id,
        kind: schema.dealChannels.kind,
        title: schema.dealChannels.title,
        handle: schema.dealChannels.handle,
        lastCheckedAt: schema.dealChannels.lastCheckedAt,
        lastError: schema.dealChannels.lastError,
      },
    })
    .from(schema.dealSubscriptions)
    .innerJoin(schema.dealChannels, eq(schema.dealChannels.id, schema.dealSubscriptions.channelId))
    .where(eq(schema.dealSubscriptions.userId, userId))
    .orderBy(desc(schema.dealSubscriptions.createdAt));

  const sources: RadarSource[] = subs.map(({ sub, channel }) => ({
    id: channel.id,
    kind: channel.kind,
    title: channel.title ?? channel.handle ?? channel.id,
    handle: channel.handle,
    enabled: sub.enabled,
    lastCheckedAt: channel.lastCheckedAt,
    lastError: channel.lastError,
  }));

  const only = sources.find((s) => s.id === source);
  const ids = only ? [only.id] : sources.filter((s) => s.enabled).map((s) => s.id);
  const rows = ids.length
    ? await d
        // Solo lo que se muestra: el plan gratis de Supabase cobra por lo que se baja.
        .select({
          post: {
            id: schema.dealPosts.id,
            externalId: schema.dealPosts.externalId,
            postedAt: schema.dealPosts.postedAt,
            text: schema.dealPosts.text,
            storeLinks: schema.dealPosts.storeLinks,
            prices: schema.dealPosts.prices,
            discountPct: schema.dealPosts.discountPct,
            flags: schema.dealPosts.flags,
          },
          channel: { title: schema.dealChannels.title, handle: schema.dealChannels.handle },
          match: { reasons: schema.dealMatches.reasons },
        })
        .from(schema.dealPosts)
        .innerJoin(schema.dealChannels, eq(schema.dealChannels.id, schema.dealPosts.channelId))
        .leftJoin(
          schema.dealMatches,
          and(eq(schema.dealMatches.postId, schema.dealPosts.id), eq(schema.dealMatches.userId, userId)),
        )
        .where(and(inArray(schema.dealPosts.channelId, ids), gte(schema.dealPosts.postedAt, week)))
        .orderBy(desc(schema.dealPosts.postedAt))
        .limit(80)
    : [];

  const allPosts: RadarPost[] = rows.map(({ post, channel, match }) => ({
    id: post.id,
    channelTitle: channel.title ?? channel.handle ?? "",
    channelHandle: channel.handle,
    externalId: post.externalId,
    postedAt: post.postedAt,
    text: post.text,
    storeLinks: post.storeLinks as RadarPost["storeLinks"],
    prices: post.prices,
    discountPct: post.discountPct,
    flags: post.flags,
    reasons: match?.reasons ?? null,
    categories: dealCategories(post.text).map((c) => DEAL_CATEGORIES[c].label),
  }));

  const [profile, aiKeys, summaries, requests, productCouponList, aiState] = await rest;
  // Palabras que no quiere ver (/bloquear en el bot, o Preferencias).
  const blocked = profile?.radarBlockWords ?? [];
  const posts = allPosts.filter((p) => !blockedWord(p.text, blocked, profile?.radarCatsAlways));
  // IAs pegadas en Ajustes (sin descifrar: solo nombres).
  const savedAi = aiKeys.map((k) => k.name);
  return {
    sources,
    only,
    posts,
    productCoupons: productCouponList,
    requests: requests.map((r) => ({ id: r.id, text: requestText(r) })),
    keywords: profile?.radarKeywords ?? [],
    priceErrors: profile?.radarPriceErrors ?? true,
    hotLevel: profile?.radarHotLevel ?? 2,
    hotWords: profile?.radarHotWords ?? [],
    catsInclude: profile?.radarCatsInclude ?? [],
    catsExclude: profile?.radarCatsExclude ?? [],
    blockWords: profile?.radarBlockWords ?? [],
    telegramLinked: !!profile?.telegramChatId,
    summaries: summaries.map(({ s: x, title, handle }) => ({
      id: x.id,
      chat: title ?? handle ?? "Chat",
      title: x.title,
      bullets: x.bullets,
      messageCount: x.messageCount,
      createdAt: x.createdAt,
      url: handle && x.firstExternalId ? `https://t.me/${handle}/${x.firstExternalId}` : null,
    })),
    // La clave puede estar solo en el worker (PC/GitHub): el worker deja la marca "ai_ready" al usarla.
    aiEnabled:
      llmAvailable() ||
      savedAi.length > 0 ||
      aiState.some((r) => r.id === "ai_ready"),
    // IAs puestas (en Vercel o, según la marca del worker, en el PC/GitHub), en el orden en que se prueban.
    aiNames: [
      ...new Set([
        ...llmProviders().map((p) => p.name),
        ...aiState.filter((r) => r.id.startsWith("ai:")).map((r) => r.id.slice(3)),
        ...savedAi,
      ]),
    ],
    aiPaused: profile?.pauseAi ?? false,
    radarPaused: profile?.pauseRadar ?? false,
  };
}
