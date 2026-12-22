import type { Database } from "@rastreador/db";
import { claimTelegramHunts, failTelegramHunt, finishTelegramHunt, huntsNeedingWeb, queueDailyHunts, runWebHunt, type TelegramHit } from "@rastreador/db/coupon-hunt";
import { notifyFinishedHunts } from "@rastreador/db/telegram";
import { extractCoupons } from "@rastreador/core";
import { Api, type TelegramClient } from "telegram";
import { env } from "./env";

/*
 * Parte de Telegram del buscador de cupones, con la cuenta dedicada. SOLO LEE: no se une a canales ni grupos,
 * no escribe y no marca nada como leído. Busca:
 * 1. En todos los chats de la cuenta (búsqueda global de Telegram), últimos 30 días.
 * 2. En canales y grupos PÚBLICOS de cupones/ofertas de Chile que encuentra el buscador de Telegram
 *    (sin unirse: los mensajes de un canal público se pueden leer sin ser miembro).
 * 3. Cada código encontrado, en todos lados: así aparecen los "me funcionó" / "ya no sirve".
 * Va despacio (pausas entre consultas) para no gatillar los límites de Telegram con la cuenta.
 */

const PAUSE_MS = 1_200;
const DAYS = 30;
const MAX_PUBLIC_CHATS = 10;
// Cupones y también campañas con tarjetas y bancos.
const COUPON_WORD = /cup[oó]n|c[oó]digo|code|dcto|descuento|tarjeta|banco|cuotas|cashback/i;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface ChatRef {
  title: string;
  handle?: string;
}

function chatsById(chats: Api.TypeChat[]): Map<string, ChatRef> {
  const m = new Map<string, ChatRef>();
  for (const c of chats) {
    if (c instanceof Api.Channel || c instanceof Api.Chat) {
      m.set(String(c.id), { title: c.title, handle: c instanceof Api.Channel ? (c.username ?? undefined) : undefined });
    }
  }
  return m;
}

const peerKey = (p: Api.TypePeer | undefined) =>
  p instanceof Api.PeerChannel ? String(p.channelId) : p instanceof Api.PeerChat ? String(p.chatId) : undefined;

/** Búsqueda global en los chats de la cuenta. */
async function searchGlobal(client: TelegramClient, q: string, minDate: number): Promise<TelegramHit[]> {
  const r = await client.invoke(
    new Api.messages.SearchGlobal({
      q,
      filter: new Api.InputMessagesFilterEmpty(),
      minDate,
      maxDate: 0,
      offsetRate: 0,
      offsetPeer: new Api.InputPeerEmpty(),
      offsetId: 0,
      limit: 60,
    }),
  );
  if (!("messages" in r)) return [];
  const chats = chatsById(r.chats);
  const out: TelegramHit[] = [];
  for (const m of r.messages) {
    if (!(m instanceof Api.Message) || !m.message) continue;
    const chat = chats.get(peerKey(m.peerId) ?? "");
    if (!chat) continue; // mensajes privados: no se usan
    out.push({ chatTitle: chat.title, handle: chat.handle, messageId: m.id, date: new Date(m.date * 1000), text: m.message });
  }
  return out;
}

/** Canales y grupos públicos que el buscador de Telegram muestra para estas palabras. */
async function findPublicChats(client: TelegramClient, queries: string[]): Promise<Api.Channel[]> {
  const found = new Map<string, Api.Channel>();
  for (const q of queries) {
    try {
      const r = await client.invoke(new Api.contacts.Search({ q, limit: 15 }));
      for (const c of r.chats) {
        if (c instanceof Api.Channel && c.username && !found.has(String(c.id))) found.set(String(c.id), c);
      }
    } catch {
      /* consulta rechazada: se sigue con la siguiente */
    }
    await sleep(PAUSE_MS);
  }
  return [...found.values()].slice(0, MAX_PUBLIC_CHATS);
}

/** Busca dentro de un canal o grupo público (sin unirse). */
async function searchInChat(client: TelegramClient, chat: Api.Channel, q: string, minDate: number): Promise<TelegramHit[]> {
  const msgs = await client.getMessages(chat, { search: q, limit: 40 });
  return msgs
    .filter((m): m is Api.Message => m instanceof Api.Message && !!m.message && m.date >= minDate)
    .map((m) => ({ chatTitle: chat.title, handle: chat.username ?? undefined, messageId: m.id, date: new Date(m.date * 1000), text: m.message }));
}

export async function huntTelegram(client: TelegramClient, store: string, extra?: string | null): Promise<TelegramHit[]> {
  const minDate = Math.floor(Date.now() / 1000) - DAYS * 86_400;
  const s = store.trim();
  const hits: TelegramHit[] = [];
  const add = (list: TelegramHit[]) => {
    for (const h of list) if (!hits.some((x) => x.chatTitle === h.chatTitle && x.messageId === h.messageId)) hits.push(h);
  };

  // 1. Chats de la cuenta.
  const globalQueries = s ? [s, ...(extra ? [`${s} ${extra}`] : [])] : ["cupón", "código descuento", "cupon"];
  for (const q of globalQueries) {
    add((await searchGlobal(client, q, minDate).catch(() => [])).filter((h) => COUPON_WORD.test(h.text)));
    await sleep(PAUSE_MS);
  }

  // 2. Canales y grupos públicos de cupones (sin unirse).
  const publicQueries = ["cupones chile", "descuentos chile", "ofertas chile", ...(s ? [`${s} cupones`, `${s} ofertas`] : ["codigos descuento chile"])];
  const publicChats = await findPublicChats(client, publicQueries);
  for (const chat of publicChats) {
    for (const q of s ? [s] : ["cupón", "código"]) {
      add((await searchInChat(client, chat, q, minDate).catch(() => [])).filter((h) => COUPON_WORD.test(h.text)));
      await sleep(PAUSE_MS);
    }
  }

  // 3. Cada código, en todos lados: comentarios de si funciona o no (hasta 8 códigos).
  const codes = [...new Set(hits.flatMap((h) => extractCoupons(h.text).map((c) => c.code)))].slice(0, 8);
  for (const code of codes) {
    const mentions = await searchGlobal(client, code, minDate).catch(() => []);
    await sleep(PAUSE_MS);
    const talk = mentions.map((m) => m.text).filter((t) => t.length <= 400);
    for (const h of hits) if (h.text.toUpperCase().includes(code)) h.replies = [...(h.replies ?? []), ...talk.filter((t) => t !== h.text)].slice(0, 20);
    // Mensajes nuevos con el código (otro grupo lo publicó): también cuentan como fuente.
    add(mentions.filter((m) => COUPON_WORD.test(m.text)));
  }
  return hits;
}

/**
 * Atiende las búsquedas de cupones pendientes: la parte de internet que la web no pudo hacer y la de Telegram.
 * `client`: cuenta dedicada ya conectada (o undefined si no hay).
 */
export async function processCouponHunts(db: Database, client: TelegramClient | undefined, log: (...a: unknown[]) => void = console.log): Promise<void> {
  // Búsqueda diaria (una tienda por persona) y, al final, los avisos de lo que terminó.
  await queueDailyHunts(db).catch((err: Error) => log("Cupones (diaria):", err.message));
  for (const id of await huntsNeedingWeb(db).catch(() => [])) {
    await runWebHunt(db, id, { ifNoAi: "skip", budgetMs: 150_000 }).catch((err: Error) => log("Cupones (internet):", err.message));
  }
  const hunts = await claimTelegramHunts(db).catch(() => []);
  for (const h of hunts) {
    if (!client) {
      await failTelegramHunt(db, h.id, "sin cuenta dedicada conectada en esta pasada");
      continue;
    }
    try {
      const hits = await huntTelegram(client, h.store, h.extra);
      const n = await finishTelegramHunt(db, h.id, h.store, hits);
      log(`Cupones (Telegram): ${n} candidatos`);
    } catch (err) {
      await failTelegramHunt(db, h.id, `error (${(err as Error).message.slice(0, 100)})`);
    }
  }
  if (env.telegramToken) await notifyFinishedHunts(db, { token: env.telegramToken, appUrl: env.appUrl }).catch((err: Error) => log("Cupones (aviso):", err.message));
}
