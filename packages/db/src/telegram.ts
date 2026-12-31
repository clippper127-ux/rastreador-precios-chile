import { EXTENSION_STORES, adapters, parseBlockRequest, parseBlockWords, parseJudge, parseListingUrl, parseRequest } from "@rastreador/core";
import { and, eq, gt, ne, sql } from "drizzle-orm";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import {
  answerPending,
  askTarget,
  binsReply,
  blockReply,
  BOT_COMMANDS,
  cleanTerm,
  couponsReply,
  dailyReply,
  dealsReply,
  dropRequestReply,
  finishedHuntReply,
  helpReply,
  huntReply,
  judgeReply,
  listReply,
  muteReply,
  pauseReply,
  requestReply,
  requestsReply,
  searchReply,
  shoppingReply,
  setTarget,
  targetInText,
  tasteReply,
  toggleTaste,
  unblockReply,
  voteReply,
  type BotButton,
  type BotReply,
} from "./bot-replies";
import type { Database } from "./client";
import { claimFinishedHunts } from "./coupon-hunt";
import { bringHistory } from "./product-history";
import * as schema from "./schema";
import { disableGroupRadar, enableGroupRadar, ingestGroupMessage } from "./radar";
import { ensureTracked, takeRateLimit } from "./track";

/*
 * Bot de Telegram. Dos formas de recibir mensajes, y elige sola:
 *   1. Webhook (al instante): Telegram llama a /api/telegram de la web publicada. El worker lo registra solo
 *      cuando comprueba que la web responde con el mismo token (ver syncWebhook).
 *   2. getUpdates (cada pasada del worker): respaldo si no hay web pública o el webhook está fallando.
 *
 * Comandos (ver BOT_COMMANDS en bot-replies.ts): /lista, /ofertas, /cupones, /buscar, /tarjetas, /pausa,
 * /reanudar, /clave, /ayuda, /stop y /start <código> (vincula el chat; código de Ajustes, vence en 15 min).
 * Un mensaje con links de tiendas (p. ej. reenviado desde un grupo de ofertas) → los sigue. Otro texto → lo busca.
 */

const API = (token: string, method: string) => `https://api.telegram.org/bot${token}/${method}`;

async function tg<T>(token: string, method: string, body?: unknown): Promise<T> {
  // Cortes de red momentáneos ("fetch failed"): hasta 3 intentos. Los errores que responde Telegram no se reintentan.
  // Si pide esperar unos segundos ("Too Many Requests"), se espera lo que dice y se repite.
  let json: { ok: boolean; result: T; description?: string; parameters?: { retry_after?: number } };
  for (let attempt = 1; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(API(token, method), {
        method: body ? "POST" : "GET",
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      if (attempt >= 3) throw err;
      await new Promise((r) => setTimeout(r, attempt * 2_000));
      continue;
    }
    json = (await res.json()) as typeof json;
    if (json.ok) return json.result;
    const pause = json.parameters?.retry_after;
    if (!pause || pause > 15 || attempt >= 3) throw new Error(`Telegram ${method}: ${json.description ?? res.status}`);
    await new Promise((r) => setTimeout(r, (pause + 1) * 1_000));
  }
}

let cachedUsername: string | undefined;
export async function getBotUsername(token: string): Promise<string> {
  cachedUsername ??= (await tg<{ username: string }>(token, "getMe")).username;
  return cachedUsername;
}

/** Genera un código de vinculación (15 min) y devuelve el link t.me para abrir el bot. */
export async function createTelegramLink(db: Database, userId: string, token: string): Promise<{ url: string; code: string }> {
  const code = randomBytes(9).toString("base64url");
  await db
    .insert(schema.profiles)
    .values({ id: userId, telegramLinkCode: code, telegramLinkExpiresAt: new Date(Date.now() + 15 * 60_000) })
    .onConflictDoUpdate({
      target: schema.profiles.id,
      set: { telegramLinkCode: code, telegramLinkExpiresAt: new Date(Date.now() + 15 * 60_000) },
    });
  return { url: `https://t.me/${await getBotUsername(token)}?start=${code}`, code };
}

export async function unlinkTelegram(db: Database, userId: string) {
  await db.update(schema.profiles).set({ telegramChatId: null, telegramLinkCode: null }).where(eq(schema.profiles.id, userId));
}

const keyboard = (rows: BotButton[][]) => rows.map((row) => row.map((b) => (b.url ? { text: b.text, url: b.url } : { text: b.text, callback_data: b.data })));

export async function sendTelegram(token: string, chatId: number, text: string, opts: { html?: boolean; buttons?: BotButton[][] } = {}) {
  await tg(token, "sendMessage", {
    chat_id: chatId,
    text,
    disable_web_page_preview: true,
    ...(opts.html && { parse_mode: "HTML" }),
    ...(opts.buttons?.length && {
      reply_markup: { inline_keyboard: keyboard(opts.buttons) },
    }),
  });
}

// ─── Links en mensajes (grupos de ofertas) ──────────────────────────────────

interface TgEntity {
  type: string;
  offset: number;
  length: number;
  url?: string;
}
interface TgMessage {
  message_id: number;
  date?: number;
  from?: { id: number };
  chat: { id: number; type: string; title?: string };
  text?: string;
  caption?: string;
  entities?: TgEntity[];
  caption_entities?: TgEntity[];
  /** Presente si es un mensaje reenviado. */
  forward_origin?: unknown;
}

/** URLs de un mensaje: texto plano y links con texto ("Ver oferta" → url). */
export function urlsInMessage(msg: Pick<TgMessage, "text" | "caption" | "entities" | "caption_entities">): string[] {
  const text = msg.text ?? msg.caption ?? "";
  const entities = msg.entities ?? msg.caption_entities ?? [];
  const urls = new Set<string>();
  for (const e of entities) {
    if (e.type === "text_link" && e.url) urls.add(e.url);
    if (e.type === "url") urls.add(text.slice(e.offset, e.offset + e.length));
  }
  for (const m of text.matchAll(/https?:\/\/[^\s<>()]+/g)) urls.add(m[0].replace(/[.,;!?)]+$/, ""));
  return [...urls].map((u) => (/^https?:\/\//i.test(u) ? u : `https://${u}`)).slice(0, 5);
}

/** IP privada, local o reservada (no se le hacen requests: evita usar el servidor para llegar a redes internas). */
export function isPrivateIp(ip: string): boolean {
  const v = ip.toLowerCase().replace(/^::ffff:/, "");
  if (isIP(v) === 4) {
    const [a = 0, b = 0] = v.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19));
  }
  return v === "::" || v === "::1" || /^f[cd]/.test(v) || /^fe[89ab]/.test(v) || /^ff/.test(v);
}

/** El dominio solo resuelve a IPs públicas (si alguna es privada, se rechaza). */
export async function resolvesPublic(hostname: string): Promise<boolean> {
  try {
    const addrs = await lookup(hostname, { all: true });
    return addrs.length > 0 && addrs.every((a) => !isPrivateIp(a.address));
  } catch {
    return false;
  }
}

/** Sigue redirecciones de links acortados o de afiliados hasta llegar a la tienda (máx. 5 saltos). */
export async function resolveLink(url: string): Promise<string> {
  let current = url;
  for (let i = 0; i < 5; i++) {
    if (parseListingUrl(current).ok) return current;
    // Solo https a dominios públicos: nunca IPs, localhost ni redes internas.
    const u = new URL(current);
    if (u.protocol !== "https:" || /^(localhost|[\d.]+|\[.*\])$/i.test(u.hostname) || !u.hostname.includes(".")) return current;
    if (u.port && u.port !== "443") return current;
    if (!(await resolvesPublic(u.hostname))) return current;
    try {
      const res = await fetch(current, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(4_000) });
      const loc = res.headers.get("location");
      if (!loc || res.status < 300 || res.status >= 400) return current;
      current = new URL(loc, current).toString();
    } catch {
      return current;
    }
  }
  return current;
}

const SUPPORTED = [...adapters.map((a) => a.name), ...EXTENSION_STORES.map((s) => s.name)].join(", ");

async function handleLinks(db: Database, userId: string, urls: string[], appUrl: string, target?: number): Promise<{ text: string; tracked: number; buttons: BotButton[][]; productIds: string[] }> {
  const lines: string[] = [];
  const buttons: BotButton[][] = [];
  const productIds: string[] = [];
  let tracked = 0;
  for (const raw of urls) {
    const url = await resolveLink(raw);
    const parsed = parseListingUrl(url);
    if (!parsed.ok) {
      if (parsed.reason === "not_product") lines.push(`• ${parsed.storeName}: ese link no es la ficha de un producto.`);
      continue;
    }
    const store = await db.query.stores.findFirst({ where: eq(schema.stores.id, parsed.storeId) });
    if (!store?.enabled) {
      lines.push(`• ${parsed.storeName} todavía no está activa.`);
      continue;
    }
    const { productId } = await ensureTracked(db, userId, parsed);
    const how = parsed.mode === "server" ? "el precio llega en la próxima revisión" : "abre la ficha con la extensión para traer el precio";
    tracked++;
    productIds.push(productId);
    lines.push(`✅ Siguiendo en ${parsed.storeName} (${how}).\n${appUrl.replace(/\/+$/, "")}/producto/${productId}`);
    if (target) lines.push((await setTarget(db, userId, productId, target)).html);
    else buttons.push([{ text: `🎯 Precio objetivo${urls.length > 1 ? ` (${parsed.storeName})` : ""}`, data: `obj:${productId}` }]);
  }
  return { text: lines.length ? lines.join("\n\n") : `No encontré links de tiendas que siga. Por ahora: ${SUPPORTED}.`, tracked, buttons, productIds };
}

/**
 * Grupos y canales donde está el bot (radar de ofertas):
 *   /radar      activa el radar en este grupo para quien lo escribe (debe tener su cuenta vinculada)
 *   /radar_off  lo desactiva
 *   otros mensajes → se guardan y se cruzan con lo que siguen los suscriptores
 * Para que el bot vea TODOS los mensajes de un grupo: @BotFather → /setprivacy → Disable, y volver a agregarlo.
 */
async function handleGroupMessage(db: Database, token: string, msg: TgMessage) {
  const text = (msg.text ?? msg.caption ?? "").trim();
  const cmd = text.match(/^\/(radar_off|radar)(?:@\w+)?\b/i)?.[1]?.toLowerCase();
  if (cmd) {
    const owner = msg.from
      ? await db.query.profiles.findFirst({ where: eq(schema.profiles.telegramChatId, msg.from.id), columns: { id: true } })
      : undefined;
    if (!owner) {
      await sendTelegram(token, msg.chat.id, "Para usar el radar aquí, primero vincula tu cuenta: escríbeme por privado o ve a Ajustes → Telegram.");
      return;
    }
    if (cmd === "radar") {
      await enableGroupRadar(db, owner.id, msg.chat.id, msg.chat.title ?? "Grupo");
      await sendTelegram(token, msg.chat.id, "📡 Radar activado: te avisaré por privado cuando aquí aparezcan ofertas de lo que sigues o de tus palabras clave.");
    } else {
      await disableGroupRadar(db, owner.id, msg.chat.id);
      await sendTelegram(token, msg.chat.id, "Radar desactivado en este grupo.");
    }
    return;
  }
  if (!text && !msg.entities?.length && !msg.caption_entities?.length) return;
  await ingestGroupMessage(db, msg.chat.id, {
    id: msg.message_id,
    postedAt: msg.date ? new Date(msg.date * 1000) : new Date(),
    text: text.slice(0, 4000),
    links: urlsInMessage(msg),
  });
}

export interface TgUpdate {
  update_id: number;
  message?: TgMessage;
  channel_post?: TgMessage;
  callback_query?: { id: string; from: { id: number }; message?: { message_id: number; chat: { id: number; type: string } }; data?: string };
}

export interface BotConfig {
  token: string;
  appUrl: string;
}

/** "/cupones@MiBot paris" → { name: "cupones", arg: "paris" }. Acepta variantes comunes. */
export function parseCommand(text: string): { name: string; arg: string } | undefined {
  const m = text.match(/^\/([\p{L}_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/u);
  if (!m) return undefined;
  const raw = m[1]!.toLowerCase();
  const alias: Record<string, string> = {
    help: "ayuda", menu: "ayuda", contraseña: "clave", contrasena: "clave", password: "clave", cupon: "cupones", cupón: "cupones",
    oferta: "ofertas", tarjeta: "tarjetas", bin: "tarjetas", bins: "tarjetas", bancos: "tarjetas", pausar: "pausa", productos: "lista", aviso: "avisos", lista_compras: "compras", compra: "compras", super: "compras", pedidos: "avisos", alertas: "avisos",
    bloqueo: "bloquear", bloqueadas: "bloquear", bloquea: "bloquear", noquiero: "bloquear", palabras: "bloquear", ocultar: "bloquear", permitir: "desbloquear",
  };
  return { name: alias[raw] ?? raw, arg: (m[2] ?? "").trim() };
}

async function runCommand(db: Database, cfg: BotConfig, chatId: number, userId: string, name: string, arg: string): Promise<void> {
  const send = (r: BotReply) => sendTelegram(cfg.token, chatId, r.html, { html: true, buttons: r.buttons });
  const term = cleanTerm(arg);
  switch (name) {
    case "lista":
      return send(await listReply(db, userId, cfg.appUrl, term));
    case "ofertas":
      return send(await dealsReply(db, userId, cfg.appUrl));
    case "cupones":
      return send(await couponsReply(db, userId, cfg.appUrl, term));
    case "tarjetas":
      return send(await binsReply(db, userId, cfg.appUrl, term));
    case "buscar":
      return send(await huntReply(db, userId, cfg.appUrl, term, () => sendTelegram(cfg.token, chatId, `🔎 Buscando cupones de "${term}" en internet. Tarda cerca de un minuto.`)));
    case "conviene": {
      if (!arg) return sendTelegram(cfg.token, chatId, "Dime qué producto y a qué precio, por ejemplo: /conviene freidora oster 5 l a 34.990. O reenvíame la oferta.");
      const ask = parseJudge(`conviene ${arg}`);
      return send(await judgeReply(db, userId, cfg.appUrl, { text: arg, urls: urlsInMessage({ text: arg }), ...ask }));
    }
    case "compras":
      return send(await shoppingReply(db, userId, cfg.appUrl, arg, () => sendTelegram(cfg.token, chatId, "🛒 Comparando precios. Tarda menos de un minuto.")));
    case "avisos":
      return send(await requestsReply(db, userId));
    case "desbloquear": {
      const words = parseBlockWords(arg);
      return send(await (words.length ? unblockReply(db, userId, words) : blockReply(db, userId, [])));
    }
    case "bloquear": {
      const words = parseBlockWords(arg);
      if (arg && !words.length) return sendTelegram(cfg.token, chatId, "Escríbeme palabras de 3 letras o más, por ejemplo: /bloquear peluche, mousepad");
      return send(await blockReply(db, userId, words));
    }
    case "gustos":
      return send(await tasteReply(db, userId));
    case "diario":
      return send(await dailyReply(db, userId));
    case "pausa":
    case "reanudar":
      return send(await pauseReply(db, userId, name === "pausa"));
    case "clave": {
      const r = await temporaryPassword(db, userId, cfg.appUrl);
      await sendTelegram(cfg.token, chatId, r.text);
      // La contraseña sola y en formato de código: en Telegram se copia con un toque.
      if (r.password) await sendTelegram(cfg.token, chatId, `<code>${r.password}</code>`, { html: true });
      return;
    }
    default:
      return send(helpReply(cfg.appUrl));
  }
}

const ownerOf = (db: Database, chatId: number) =>
  db.query.profiles.findFirst({ where: eq(schema.profiles.telegramChatId, chatId), columns: { id: true, botPending: true } });

/** Botones que ejecutan un comando. /clave no está: cambiar la contraseña siempre se escribe. */
const BUTTON_COMMANDS = new Set(["lista", "ofertas", "cupones", "tarjetas", "buscar", "reanudar", "gustos", "avisos", "bloquear"]);

/** Botones que cambian algo o preguntan: 👍 / 👎, silenciar, precio objetivo y categorías. */
async function runButton(db: Database, cfg: BotConfig, chatId: number, messageId: number, userId: string, name: string, arg: string): Promise<void> {
  if (name === "gusto") {
    await toggleTaste(db, userId, arg);
    const r = await tasteReply(db, userId);
    await tg(cfg.token, "editMessageReplyMarkup", { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: keyboard(r.buttons ?? []) } });
    return;
  }
  const reply =
    name === "si" || name === "no" ? await voteReply(db, userId, arg, name === "si" ? 1 : -1) : name === "obj" ? await askTarget(db, userId, arg) : name === "quitar" ? await dropRequestReply(db, userId, arg) : await muteReply(db, userId, name, arg);
  if (reply) await sendReply(cfg, chatId, reply);
}

async function handlePrivateMessage(db: Database, cfg: BotConfig, msg: TgMessage): Promise<{ linked?: boolean; tracked?: number }> {
  const chatId = msg.chat.id;
  const text = (msg.text ?? (msg.forward_origin ? msg.caption : undefined) ?? "").trim();
  const cmd = parseCommand(text);

  if (cmd?.name === "start" && /^[A-Za-z0-9_-]{6,40}$/.test(cmd.arg)) {
    const [profile] = await db
      .update(schema.profiles)
      .set({ telegramChatId: chatId, telegramLinkCode: null, telegramLinkExpiresAt: null })
      .where(and(eq(schema.profiles.telegramLinkCode, cmd.arg), gt(schema.profiles.telegramLinkExpiresAt, new Date())))
      .returning({ id: schema.profiles.id });
    if (!profile) {
      await sendTelegram(cfg.token, chatId, "Ese código venció o no es válido. Genera uno nuevo en Ajustes → Telegram.");
      return {};
    }
    // Un chat pertenece a una sola cuenta: la última que se vinculó con un código válido.
    await db.update(schema.profiles).set({ telegramChatId: null }).where(and(eq(schema.profiles.telegramChatId, chatId), ne(schema.profiles.id, profile.id)));
    await sendTelegram(cfg.token, chatId, "✅ Listo: te avisaré aquí cuando bajen los precios que sigues.");
    await runCommand(db, cfg, chatId, profile.id, "ayuda", "");
    return { linked: true };
  }

  const owner = await ownerOf(db, chatId);
  if (cmd?.name === "stop") {
    if (owner) await unlinkTelegram(db, owner.id);
    await sendTelegram(cfg.token, chatId, "Listo, ya no te enviaré avisos. Puedes volver a vincularme desde Ajustes.");
    return {};
  }
  if (!owner) {
    await sendTelegram(cfg.token, chatId, "Hola 👋 Primero vincula tu cuenta: app → Ajustes → Telegram → Vincular.");
    return {};
  }
  if (cmd) {
    await runCommand(db, cfg, chatId, owner.id, cmd.name, cmd.arg);
    return {};
  }
  const urls = urlsInMessage(msg);
  if (urls.length) {
    // "avísame bajo 25.000" junto al link. En un reenvío los precios son de la oferta, no un pedido.
    const own = msg.forward_origin ? "" : (msg.text ?? msg.caption ?? "").replace(/https?:\/\/\S+/g, " ");
    const target = targetInText(own);
    const ask = parseJudge(own);
    // "¿conviene?" + link: solo la opinión. Un link solo, o una oferta reenviada: se sigue (si se puede) y se opina.
    const reply = ask ? undefined : await handleLinks(db, owner.id, urls, cfg.appUrl, target);
    if (reply?.tracked) await sendTelegram(cfg.token, chatId, reply.text, { buttons: reply.buttons });
    // El historial previo se busca al final, para no demorar la respuesta. Si no alcanza, lo trae el worker.
    const history = async () => {
      for (const id of reply?.productIds.slice(0, 2) ?? []) await bringHistory(db, id).catch(() => undefined);
    };
    if (target) {
      await history();
      return { tracked: reply?.tracked ?? 0 };
    }
    const opinion = await judgeReply(db, owner.id, cfg.appUrl, { text: msg.text ?? msg.caption ?? "", urls, ...(ask?.price && { price: ask.price }), ...(ask && ask.title.length >= 8 && { title: ask.title }) });
    await sendReply(cfg, chatId, opinion);
    await history();
    return { tracked: reply?.tracked ?? 0 };
  }
  const answer = await answerPending(db, owner.id, owner.botPending, text);
  if (answer) {
    await sendReply(cfg, chatId, answer);
    return {};
  }
  // "¿conviene la freidora oster 5 l a 34.990?", o una oferta reenviada sin link.
  const ask = parseJudge(text);
  if ((ask && ask.title.length >= 4) || (msg.forward_origin && text.length >= 15)) {
    await sendReply(cfg, chatId, await judgeReply(db, owner.id, cfg.appUrl, { text, urls: [], ...ask }));
    return {};
  }
  // "no quiero ver peluches".
  const unwanted = parseBlockRequest(text);
  if (unwanted) {
    await sendReply(cfg, chatId, await blockReply(db, owner.id, unwanted));
    return {};
  }
  // "avísame si sale una freidora bajo 40.000".
  const wanted = parseRequest(text);
  if (wanted) {
    await sendReply(cfg, chatId, await requestReply(db, owner.id, wanted));
    return {};
  }
  // Texto corto ("paris", "zapatillas vans"): se busca en su lista y en los cupones. Lo demás → ayuda.
  // Con muchos dígitos seguidos no se busca ni se repite: podría ser el número de una tarjeta.
  const term = text.length <= 40 && !/\d(?:[ -]?\d){7}/.test(text) ? cleanTerm(text) : "";
  if (term.length >= 2) await sendReply(cfg, chatId, await searchReply(db, owner.id, cfg.appUrl, term));
  else await sendReply(cfg, chatId, helpReply(cfg.appUrl));
  return {};
}

const sendReply = (cfg: BotConfig, chatId: number, r: BotReply) => sendTelegram(cfg.token, chatId, r.html, { html: true, buttons: r.buttons });

/** Procesa un mensaje o un botón. Nunca lanza: si algo falla, lo registra y le avisa a la persona. */
export async function handleUpdate(db: Database, cfg: BotConfig, u: TgUpdate): Promise<{ linked?: boolean; tracked?: number }> {
  const msg = u.message ?? u.channel_post;
  if (msg && msg.chat.type !== "private") {
    try {
      await handleGroupMessage(db, cfg.token, msg);
    } catch (err) {
      console.warn("Telegram: error en mensaje de grupo:", (err as Error).message.slice(0, 160));
    }
    return {};
  }
  const cb = u.callback_query;
  const chatId = msg?.chat.id ?? (cb?.message?.chat.type === "private" ? cb.message.chat.id : undefined);
  if (chatId == null) return {};
  try {
    // Un mismo mensaje no se atiende dos veces (Telegram lo repite si cree que no llegó).
    if (!(await takeRateLimit(db, `tg-update:${u.update_id}`, 1, 86_400))) return {};
    if (msg) {
      await tg(cfg.token, "sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => undefined);
      return await handlePrivateMessage(db, cfg, msg);
    }
    if (!cb) return {};
    await tg(cfg.token, "answerCallbackQuery", { callback_query_id: cb.id }).catch(() => undefined);
    const owner = await ownerOf(db, chatId);
    const [name = "", ...arg] = (cb.data ?? "").split(":");
    if (!owner) await sendTelegram(cfg.token, chatId, "Este chat no está vinculado a ninguna cuenta.");
    else if (BUTTON_COMMANDS.has(name)) await runCommand(db, cfg, chatId, owner.id, name, arg.join(":"));
    else await runButton(db, cfg, chatId, cb.message!.message_id, owner.id, name, arg.join(":"));
  } catch (err) {
    console.warn("Telegram: error procesando un mensaje:", (err as Error).message.slice(0, 160));
    await sendTelegram(cfg.token, chatId, "Algo falló al responderte. Prueba de nuevo en un momento.").catch(() => undefined);
  }
  return {};
}

/** Avisa por Telegram las búsquedas de cupones que terminaron en segundo plano. Devuelve cuántas avisó. */
export async function notifyFinishedHunts(db: Database, cfg: BotConfig): Promise<number> {
  let sent = 0;
  for (const hunt of await claimFinishedHunts(db)) {
    const p = await db.query.profiles.findFirst({ where: eq(schema.profiles.id, hunt.userId), columns: { telegramChatId: true, pauseAlerts: true } });
    if (!p?.telegramChatId || p.pauseAlerts) continue;
    try {
      const reply = await finishedHuntReply(db, hunt, cfg.appUrl);
      if (!reply) continue;
      await sendReply(cfg, p.telegramChatId, reply);
      sent++;
    } catch (err) {
      console.warn("Telegram: no se pudo avisar una búsqueda:", (err as Error).message.slice(0, 160));
    }
  }
  return sent;
}

// ─── Webhook ─────────────────────────────────────────────────────────────────

const ALLOWED_UPDATES = ["message", "channel_post", "callback_query"];

/** Secreto del webhook, derivado del token del bot: no hay otra clave que configurar ni guardar. */
export const webhookSecret = (token: string) => createHmac("sha256", token).update("rastreador-webhook-v1").digest("hex");

export function validWebhookSecret(token: string, header: string | null): boolean {
  const want = Buffer.from(webhookSecret(token));
  const got = Buffer.from(header ?? "");
  return got.length === want.length && timingSafeEqual(got, want);
}

/**
 * Deja el bot en modo webhook si la web publicada puede atenderlo. Devuelve true si está activo (entonces no se
 * usa getUpdates: Telegram no permite los dos a la vez).
 */
async function syncWebhook(cfg: BotConfig): Promise<boolean> {
  const info = await tg<{ url: string; pending_update_count: number; last_error_date?: number; allowed_updates?: string[] }>(cfg.token, "getWebhookInfo");
  // La app corriendo en el PC (http://localhost) no toca el webhook de la web publicada.
  const pub = /^https:\/\//.test(cfg.appUrl);
  if (info.url) {
    const failing = info.pending_update_count > 0 && !!info.last_error_date && Date.now() / 1000 - info.last_error_date < 15 * 60;
    const current = !pub || (info.url === webhookUrl(cfg) && ALLOWED_UPDATES.every((a) => info.allowed_updates?.includes(a)));
    if (!failing && current) return true;
    if (failing) {
      // La web no está recibiendo: se leen aquí los pendientes. La próxima pasada vuelve a probar el webhook.
      console.warn("Telegram: el webhook está fallando; se leen los mensajes desde aquí.");
      await tg(cfg.token, "deleteWebhook", { drop_pending_updates: false });
      return false;
    }
  }
  if (!pub) return false;
  // ¿La web publicada ya tiene la ruta y el mismo token? Un "hola" vacío con el secreto lo comprueba.
  const ready = await fetch(webhookUrl(cfg), {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-telegram-bot-api-secret-token": webhookSecret(cfg.token) },
    body: "{}",
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  }).then(
    (r) => r.status === 200,
    () => false,
  );
  if (!ready) {
    if (info.url) await tg(cfg.token, "deleteWebhook", { drop_pending_updates: false });
    return false;
  }
  await tg(cfg.token, "setWebhook", { url: webhookUrl(cfg), secret_token: webhookSecret(cfg.token), allowed_updates: ALLOWED_UPDATES, max_connections: 5 });
  await tg(cfg.token, "setMyCommands", { commands: BOT_COMMANDS, scope: { type: "all_private_chats" } }).catch(() => undefined);
  console.log("Telegram: webhook activado (el bot responde al instante).");
  return true;
}

const webhookUrl = (cfg: BotConfig) => `${cfg.appUrl.replace(/\/+$/, "")}/api/telegram`;

/**
 * Lee mensajes nuevos del bot y los procesa, salvo que el webhook esté activo. Seguro de llamar desde varios
 * lugares: el offset se guarda en bot_state y Telegram no repite updates confirmados.
 */
export async function processTelegramUpdates(db: Database, cfg: BotConfig): Promise<{ processed: number; linked: number; tracked: number }> {
  // El menú de comandos se actualiza una vez al día (antes, solo al activar el webhook: los comandos nuevos no salían).
  if (await takeRateLimit(db, `bot-menu:${BOT_COMMANDS.length}`, 1, 86_400).catch(() => false))
    await tg(cfg.token, "setMyCommands", { commands: BOT_COMMANDS, scope: { type: "all_private_chats" } }).catch(() => undefined);
  if (await syncWebhook(cfg)) return { processed: 0, linked: 0, tracked: 0 };
  const [state] = await db.select().from(schema.botState).where(eq(schema.botState.id, "telegram"));
  const updates = await tg<TgUpdate[]>(cfg.token, "getUpdates", {
    offset: (state?.lastUpdateId ?? 0) + 1,
    timeout: 0,
    allowed_updates: ALLOWED_UPDATES,
  });
  let linked = 0;
  let tracked = 0;
  for (const u of updates) {
    const r = await handleUpdate(db, cfg, u);
    if (r.linked) linked++;
    tracked += r.tracked ?? 0;
  }
  if (updates.length) {
    const last = updates[updates.length - 1]!.update_id;
    await db
      .insert(schema.botState)
      .values({ id: "telegram", lastUpdateId: last })
      .onConflictDoUpdate({ target: schema.botState.id, set: { lastUpdateId: last, updatedAt: sql`now()` } });
  }
  return { processed: updates.length, linked, tracked };
}

// ─── Recuperar acceso sin correo ─────────────────────────────────────────────

/** Sin letras ni números que se confunden (0/O, 1/l/I). */
const PASS_CHARS = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function makeTemporaryPassword(len = 16): string {
  const bytes = randomBytes(len);
  let out = "";
  for (const b of bytes) out += PASS_CHARS[b % PASS_CHARS.length];
  return out;
}

/**
 * /clave: pone una contraseña temporal nueva a la cuenta vinculada a este chat. Devuelve el mensaje con las
 * instrucciones y, aparte, la contraseña (se manda sola, en formato de código, para copiarla con un toque).
 * Solo funciona desde el chat vinculado (el mismo donde llegan las alertas). Máx. 5 por día.
 * La contraseña se guarda con bcrypt (el mismo formato de Supabase Auth); no queda escrita en ningún log.
 */
export async function temporaryPassword(db: Database, userId: string, appUrl?: string): Promise<{ text: string; password?: string }> {
  if (!(await takeRateLimit(db, `tg-clave:${userId}`, 5, 86_400))) return { text: "Ya pediste 5 contraseñas hoy. Prueba mañana o entra con el link del correo." };
  const password = makeTemporaryPassword();
  try {
    const rows = (await db.execute(sql`
      update auth.users
      set encrypted_password = extensions.crypt(${password}, extensions.gen_salt('bf', 10)), updated_at = now()
      where id = ${userId}::uuid and deleted_at is null
      returning id
    `)) as unknown as { id: string }[];
    if (!rows.length) return { text: "No encontré tu cuenta para cambiarle la contraseña." };
  } catch (err) {
    console.warn("Telegram /clave:", (err as Error).message.slice(0, 160));
    return { text: "No pude cambiar la contraseña (error de la base). Avísale a quien mantiene la app." };
  }
  const login = appUrl ? `${appUrl.replace(/\/+$/, "")}/login` : "la app";
  return {
    password,
    text: [
      "🔑 Contraseña temporal nueva: va en el mensaje de abajo. Tócala una vez y queda copiada.",
      "",
      `Entra en ${login} con tu correo y esa contraseña. Después cámbiala en Ajustes → Contraseña y borra estos mensajes.`,
      "Si no fuiste tú, escribe /clave de nuevo para cambiarla y desvincula el bot con /stop.",
    ].join("\n"),
  };
}
