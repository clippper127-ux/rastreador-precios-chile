import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createDb, schema } from "@rastreador/db";
import { httpTransport } from "@rastreador/db/alerts";
import { backfillBinsOnce, ingestReaderChat, notifyDealMatches, notifyNewBins, pollPublicChannels, radarWanted, readerChatStates, scoreHotPosts } from "@rastreador/db/radar";
import { saveTraffic } from "@rastreador/db/usage";
import { notifyProductCoupons } from "@rastreador/db/product-coupons";
import { readPostImages } from "@rastreador/db/image-reader";
import { summarizeHotTopics } from "@rastreador/db/summaries";
import { processTelegramUpdates } from "@rastreador/db/telegram";
import { Api } from "telegram";
import { processCouponHunts } from "./coupon-hunt-telegram";
import { env } from "./env";
import { alertVerification } from "./reader-health";
import { listChats, photoDownloader, readChats, readerClient, toRawPosts, type ChatInfo } from "./telegram-reader";

/** Cada cuánto se pregunta por mensajes nuevos (Telegram no "empuja" los de grupos grandes a esta cuenta). */
const POLL_MS = 60_000;

/*
 * Radar CASI EN TIEMPO REAL (en tu PC): pregunta cada minuto por mensajes nuevos en los grupos de la
 * cuenta dedicada y avisa al tiro, mientras el PC esté prendido. (Se probó escuchar los mensajes "en vivo",
 * pero Telegram no los envía a esta cuenta para grupos grandes; una consulta liviana por grupo por minuto sí.) GitHub sigue revisando cada 30 min como respaldo y se
 * salta las pasadas mientras este programa está activo (latido cada minuto en bot_state "radar_live").
 *
 * Usa su PROPIA sesión (TG_SESSION_LIVE, `pnpm telegram:login --live`): Telegram puede cerrar una sesión
 * que se usa desde dos lugares a la vez. Solo lee; no escribe ni marca mensajes como leídos.
 *   pnpm radar:live
 */

/*
 * Registro en archivo escrito por el propio programa (no por la redirección del lanzador .cmd: al encender el PC
 * esa redirección fallaba en silencio y el registro quedaba vacío). %LOCALAPPDATA%\Rastreador\radar-live.log;
 * si no se puede, en la carpeta del usuario. Se vacía cuando pasa de ~1 MB.
 */
const LOG_FILES = [
  process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Rastreador", "radar-live.log"),
  path.join(os.homedir(), "rastreador-radar-live.log"),
].filter((f): f is string => !!f);
let logFile: string | undefined;
function writeLog(line: string) {
  for (const f of logFile ? [logFile] : LOG_FILES) {
    try {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      if (fs.existsSync(f) && fs.statSync(f).size > 1_000_000) fs.writeFileSync(f, "");
      fs.appendFileSync(f, `${line}\n`);
      logFile = f;
      return;
    } catch {
      if (logFile === f) logFile = undefined; // se reintenta en todas la próxima vez
    }
  }
}
const log = (...a: unknown[]) => {
  const line = [new Date().toLocaleString("es-CL"), ...a.map((x) => (typeof x === "string" ? x : String(x)))].join(" ");
  console.log(line);
  writeLog(line);
};

async function main() {
  log(`==== radar-live inicia (pid ${process.pid})`);
  const apiId = Number(process.env.TG_API_ID);
  const apiHash = process.env.TG_API_HASH?.trim();
  const session = process.env.TG_SESSION_LIVE?.trim();
  if (!apiId || !apiHash || !session) throw new Error("Falta TG_API_ID, TG_API_HASH o TG_SESSION_LIVE en .env (pnpm telegram:login --live)");

  const db = createDb(env.databaseUrl, { max: 3 });
  const transport = httpTransport({ appUrl: env.appUrl, telegramToken: env.telegramToken, resendApiKey: env.resendApiKey, resendFrom: env.resendFrom });
  const client = readerClient({ apiId, apiHash, session });
  await client.connect();
  if (!(await client.checkAuthorization())) throw new Error("La sesión TG_SESSION_LIVE ya no es válida: vuelve a correr pnpm telegram:login --live");
  const photoFor = photoDownloader(client);

  let chats = new Map<number, { info: ChatInfo; entity: Api.TypeEntityLike }>();
  const refreshChats = async () => {
    chats = new Map((await listChats(client)).map((c) => [c.info.chatId, c]));
  };
  await refreshChats();
  const bins = await backfillBinsOnce(db).catch(() => 0);
  if (bins) log(`BIN de descuentos bancarios recuperados de mensajes anteriores: ${bins}`);
  log(`Vigilando ${chats.size} grupos y canales (cada ${POLL_MS / 1000} s).`);

  // Avisos: se agrupan unos segundos para no recalcular por cada mensaje de una conversación rápida.
  let pending: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  const scheduleNotify = () => {
    if (pending) return;
    pending = setTimeout(async () => {
      pending = undefined;
      if (busy) return scheduleNotify();
      busy = true;
      try {
        const hot = await scoreHotPosts(db);
        const sent = await notifyDealMatches(db, env.appUrl, transport, { photoFor });
        await notifyProductCoupons(db, env.appUrl, transport).catch((err: Error) => log("Cupones de lo que sigue:", err.message));
        await notifyNewBins(db, env.appUrl, transport).catch((err: Error) => log("Aviso de BIN:", err.message));
        if (hot || sent) log(`destacadas: ${hot} · avisos enviados: ${sent}`);
      } catch (err) {
        log("Error al avisar:", (err as Error).message);
      } finally {
        busy = false;
      }
    }, 4_000);
  };

  let received = 0;
  setInterval(() => {
    log(`${received} mensajes recibidos en la última hora`);
    received = 0;
  }, 3_600_000);

  // Cada minuto: solo los mensajes posteriores al último guardado de cada grupo (una consulta liviana por grupo).
  // Radar en pausa (Ajustes): no se lee nada hasta que alguien lo reanude. Se revisa cada minuto.
  let wanted = true;
  const poll = async () => {
    const now = await radarWanted(db).catch(() => wanted);
    if (now !== wanted) log(now ? "Radar reanudado." : "Radar en pausa (Ajustes): no se leen los grupos.");
    wanted = now;
    if (!wanted) {
      setTimeout(poll, POLL_MS);
      return;
    }
    // Una sola consulta por vuelta para todos los grupos; si falla (sin conexión), se reintenta en la siguiente.
    const states = await readerChatStates(db).catch((err: Error) => {
      log("No se pudo leer el estado de los grupos:", err.message.slice(0, 200));
      return undefined;
    });
    let fresh = 0;
    for (const { info, entity } of states ? chats.values() : []) {
      try {
        const state = states!.get(info.chatId);
        if (!state) continue; // grupo nuevo: lo agrega la relectura (punto de partida sin avisos)
        const msgs = (await client.getMessages(entity, { minId: state.lastPostId, limit: 50 })).filter(
          (m): m is Api.Message => m instanceof Api.Message,
        );
        if (!msgs.length) continue;
        received += msgs.length;
        for (const m of msgs) if (m.mentioned) await alertVerification(db, env.telegramToken, info, m);
        if (process.env.RADAR_DEBUG) log(`${msgs.length} mensajes en ${info.title.slice(0, 30)}`);
        fresh += await ingestReaderChat(db, info, toRawPosts(msgs), state);
      } catch (err) {
        log(`Error leyendo ${info.title.slice(0, 30)}:`, (err as Error).message.slice(0, 200));
      }
      await new Promise((r) => setTimeout(r, 300));
    }
    // Se puntúa una vez por vuelta y solo si llegó algo (cada cálculo baja la conversación reciente de Supabase).
    if (fresh) scheduleNotify();
    setTimeout(poll, POLL_MS);
  };
  void poll();

  // Latido (para que GitHub se salte sus pasadas) y relectura cada 10 min (reacciones, respuestas, mensajes perdidos).
  const beat = () =>
    db
      .insert(schema.botState)
      .values({ id: "radar_live", lastUpdateId: 0, updatedAt: new Date() })
      .onConflictDoUpdate({ target: schema.botState.id, set: { updatedAt: new Date() } })
      .catch((err: Error) => log("Latido falló:", err.message));
  await beat();
  // Cada minuto: latido + mensajes que le mandas al bot (links reenviados, /start), que GitHub se salta mientras este programa corre.
  setInterval(async () => {
    await beat();
    if (!env.telegramToken) return;
    try {
      const r = await processTelegramUpdates(db, { token: env.telegramToken, appUrl: env.appUrl });
      if (r.processed) scheduleNotify();
    } catch (err) {
      log("Bot:", (err as Error).message);
    }
  }, 60_000);
  // Cada 30 s: búsquedas de cupones pedidas en la web (Cupones → Buscador), con la cuenta ya conectada.
  let hunting = false;
  setInterval(async () => {
    if (hunting) return;
    hunting = true;
    try {
      await processCouponHunts(db, client, log);
    } catch (err) {
      log("Buscador de cupones:", (err as Error).message);
    } finally {
      hunting = false;
    }
  }, 30_000);
  // Cada 15 min: anota cuánto bajó de la base (para avisar antes de pasar el límite gratis).
  setInterval(() => void saveTraffic(db, "radar-pc"), 15 * 60_000);
  // Cada 90 s: ofertas publicadas como imagen en canales → la IA lee la foto (topes en image-reader.ts).
  let reading = false;
  setInterval(async () => {
    if (!wanted || reading) return;
    reading = true;
    try {
      const r = await readPostImages(db, { download: photoFor, log });
      if (r.offers) scheduleNotify();
    } catch (err) {
      log("Lector de imágenes:", (err as Error).message);
    } finally {
      reading = false;
    }
  }, 90_000);

  setInterval(async () => {
    if (!wanted) return;
    try {
      await refreshChats();
      const r = await readChats(db, client);
      await pollPublicChannels(db);
      // Temas que se calentaron en los chats → resumen con IA (si hay LLM_API_KEY).
      const talks = await summarizeHotTopics(db, env.appUrl, transport);
      if (talks.sent) log(`resúmenes de conversación enviados: ${talks.sent}`);
      if (r.newPosts || r.errors) log(`relectura: ${r.newPosts} mensajes perdidos recuperados, ${r.errors} errores`);
      scheduleNotify();
    } catch (err) {
      log("Relectura falló:", (err as Error).message);
    }
  }, 10 * 60_000);
}

main().catch((err) => {
  log((err as Error).message);
  // Sale con error: el lanzador de Windows lo vuelve a iniciar al minuto.
  process.exit(1);
});
