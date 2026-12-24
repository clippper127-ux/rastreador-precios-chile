"use server";

import { cleanRequest, DEAL_CATEGORIES, DEAL_CATEGORY_IDS, parseClp, tasteSummary } from "@rastreador/core";
import { schema } from "@rastreador/db";
import { httpTransport } from "@rastreador/db/alerts";
import { notifyDealMatches, pollPublicChannels, scoreHotPosts, subscribeChannel, tasteOf } from "@rastreador/db/radar";
import { addRequest, removeRequest, REQUESTS_MAX, requestText } from "@rastreador/db/requests";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { deliveryConfig } from "@/lib/notify";
import { getUser } from "@/lib/supabase/server";
import { takeRateLimit } from "@/lib/track";

export type RadarMsg = { ok: string } | { error: string } | undefined;

async function userId() {
  const user = await getUser();
  if (!user) redirect("/login?next=/radar");
  return user.id;
}

export async function addChannel(_prev: RadarMsg, form: FormData): Promise<RadarMsg> {
  const uid = await userId();
  if (!(await takeRateLimit(db(), `radar-add:${uid}`, 10, 60))) return { error: "Espera un minuto antes de agregar más canales." };
  const r = await subscribeChannel(db(), uid, String(form.get("channel") ?? ""));
  revalidatePath("/radar");
  return "error" in r ? r : { ok: `Agregado: ${r.title}` };
}

/** Pedido desde la página: producto y precio máximo opcional. */
export async function addDealRequest(_prev: RadarMsg, form: FormData): Promise<RadarMsg> {
  const uid = await userId();
  if (!(await takeRateLimit(db(), `pedidos:${uid}`, 20, 3600))) return { error: "Agregaste muchos seguidos. Prueba en un rato." };
  const price = String(form.get("max") ?? "").trim();
  const max = price ? parseClp(price.replace(/^\$\s*/, "").replace(/[^\d.,]/g, "")) : undefined;
  if (price && !max) return { error: "No entendí el precio. Escríbelo completo, por ejemplo 40.000." };
  const q = cleanRequest(String(form.get("query") ?? ""), max);
  if (!q) return { error: "Escribe el producto, por ejemplo: freidora de aire." };
  const row = await addRequest(db(), uid, q);
  if (!row) return { error: `Ya tienes ${REQUESTS_MAX} pedidos. Quita alguno primero.` };
  revalidatePath("/radar");
  return { ok: `Listo, vigilo ${requestText(row)}.` };
}

export async function removeDealRequest(id: number): Promise<void> {
  const uid = await userId();
  if (!Number.isSafeInteger(id)) return;
  await removeRequest(db(), uid, id);
  revalidatePath("/radar");
}

/** 👍 (1) / 👎 (-1) / quitar (null) de una oferta que el bot le mandó. Enseña qué mandar, igual que en Telegram. */
export async function voteDeal(postId: number, vote: 1 | -1 | null): Promise<void> {
  const uid = await userId();
  if (!Number.isSafeInteger(postId) || !(vote === null || vote === 1 || vote === -1)) return;
  await db()
    .update(schema.dealMatches)
    .set({ vote })
    .where(and(eq(schema.dealMatches.userId, uid), eq(schema.dealMatches.postId, postId)));
  revalidatePath("/radar/enviadas");
}

/** Voto de la pantalla rápida: no vuelve a cargar la página en cada uno (eso lo hace `finishTeaching`). */
export async function teachVote(postId: number, vote: 1 | -1 | null): Promise<void> {
  const uid = await userId();
  if (!Number.isSafeInteger(postId) || !(vote === null || vote === 1 || vote === -1)) return;
  await db()
    .update(schema.dealMatches)
    .set({ vote })
    .where(and(eq(schema.dealMatches.userId, uid), eq(schema.dealMatches.postId, postId)));
}

export interface Learned {
  label: string;
  up: number;
  down: number;
  state: "more" | "less" | "learning";
}

/** Al terminar: qué aprendió el bot con todos los votos, y Enviadas queda al día. */
export async function finishTeaching(): Promise<Learned[]> {
  const uid = await userId();
  const learned = tasteSummary(await tasteOf(db(), uid, []));
  revalidatePath("/radar/enviadas");
  revalidatePath("/radar/enviadas/votar");
  return learned.map(({ cat, ...n }) => ({ label: DEAL_CATEGORIES[cat].label, ...n }));
}

export async function toggleSource(channelId: string, enabled: boolean): Promise<void> {
  const uid = await userId();
  await db()
    .update(schema.dealSubscriptions)
    .set({ enabled })
    .where(and(eq(schema.dealSubscriptions.userId, uid), eq(schema.dealSubscriptions.channelId, channelId)));
  revalidatePath("/radar");
}

export async function removeSource(channelId: string): Promise<void> {
  const uid = await userId();
  await db()
    .delete(schema.dealSubscriptions)
    .where(and(eq(schema.dealSubscriptions.userId, uid), eq(schema.dealSubscriptions.channelId, channelId)));
  revalidatePath("/radar");
}

export async function saveRadarPrefs(_prev: RadarMsg, form: FormData): Promise<RadarMsg> {
  const uid = await userId();
  const list = (name: string, min: number, max: number) =>
    String(form.get(name) ?? "")
      .split(/[,\n]/)
      .map((k) => k.trim().replace(/\s+/g, " ").slice(0, 60))
      .filter((k) => k.length >= min)
      .slice(0, max);
  const cats = (name: string) => form.getAll(name).map(String).filter((c) => (DEAL_CATEGORY_IDS as string[]).includes(c));
  const level = Number(form.get("hotLevel"));
  const prefs = {
    radarKeywords: list("keywords", 3, 30),
    radarPriceErrors: form.get("priceErrors") === "on",
    radarHotLevel: [0, 1, 2, 3].includes(level) ? level : 2,
    // Palabras que suman puntaje (2+ caracteres: también sirve "🔥" o "-80%").
    radarHotWords: list("hotWords", 2, 40),
    radarCatsInclude: cats("catInclude"),
    // "Nunca" gana si una categoría quedó marcada en las dos listas.
    radarCatsExclude: cats("catExclude"),
    radarBlockWords: list("blockWords", 2, 40),
  };
  prefs.radarCatsInclude = prefs.radarCatsInclude.filter((c) => !prefs.radarCatsExclude.includes(c));
  await db()
    .insert(schema.profiles)
    .values({ id: uid, ...prefs })
    .onConflictDoUpdate({ target: schema.profiles.id, set: prefs });
  revalidatePath("/radar");
  return { ok: "Guardado" };
}

/** Revisar los canales ahora (máx. 1 vez por minuto por usuario). */
export async function checkRadarNow(): Promise<RadarMsg> {
  const uid = await userId();
  const d = db();
  const p = await d.query.profiles.findFirst({ where: eq(schema.profiles.id, uid), columns: { pauseRadar: true } });
  if (p?.pauseRadar) return { error: "El radar está en pausa. Reanúdalo en Ajustes → Pausas." };
  if (!(await takeRateLimit(d, `radar-check:${uid}`, 1, 60))) return { error: "Ya revisamos hace menos de un minuto." };
  const r = await pollPublicChannels(d);
  await scoreHotPosts(d);
  const cfg = deliveryConfig();
  await notifyDealMatches(d, cfg.appUrl, httpTransport(cfg), { stockBudgetMs: 8_000 });
  revalidatePath("/radar");
  return { ok: r.newPosts ? `${r.newPosts} mensajes nuevos` : "Sin mensajes nuevos" };
}
