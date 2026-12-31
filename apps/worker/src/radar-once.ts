import { createDb } from "@rastreador/db";
import { httpTransport } from "@rastreador/db/alerts";
import { backfillBinsOnce, fixBrandStoresOnce, notifyDealMatches, notifyNewBins, pollPublicChannels, radarWanted, scoreHotPosts } from "@rastreador/db/radar";
import { saveTraffic } from "@rastreador/db/usage";
import { notifyProductCoupons } from "@rastreador/db/product-coupons";
import { backfillPrices } from "@rastreador/db/prices";
import { readPostImages } from "@rastreador/db/image-reader";
import { summarizeHotTopics } from "@rastreador/db/summaries";
import { processTelegramUpdates } from "@rastreador/db/telegram";
import { processCouponHunts } from "./coupon-hunt-telegram";
import { env } from "./env";
import { photoDownloader, pollReaderAccount, readerConfig } from "./telegram-reader";

/**
 * Pasada liviana del radar de ofertas (`pnpm radar:once`): solo Telegram, sin revisar tiendas.
 * Pensada para correr seguido (GitHub Actions cada hora, o en tu PC cada pocos minutos).
 * Sin URLs ni textos de mensajes en el log: los logs de Actions pueden ser visibles.
 */
async function main() {
  const db = createDb(env.databaseUrl, { max: 2 });
  try {
    let bot = { processed: 0 };
    if (env.telegramToken) bot = await processTelegramUpdates(db, { token: env.telegramToken, appUrl: env.appUrl });
    // Radar en pausa para todos (Ajustes): no se leen canales ni grupos.
    const wanted = await radarWanted(db);
    const polled = wanted ? await pollPublicChannels(db) : { channels: 0, newPosts: 0, errors: 0 };
    const cfg = wanted ? readerConfig() : undefined;
    if (!wanted) console.log("Radar en pausa (Ajustes): no se leen canales ni grupos.");
    const transport = httpTransport({ appUrl: env.appUrl, telegramToken: env.telegramToken, resendApiKey: env.resendApiKey, resendFrom: env.resendFrom });
    let reader = { chats: 0, newPosts: 0, errors: 0 };
    let hot = 0;
    let images = { read: 0, offers: 0 };
    let notified: number | undefined;
    let huntsDone = false;
    if (cfg) {
      try {
        // Se avisa con la cuenta aún conectada, para poder mandar la foto de cada oferta.
        reader = await pollReaderAccount(db, cfg, async (client) => {
          // Ofertas publicadas como imagen en canales: la IA lee la foto antes de puntuar (ver image-reader.ts).
          images = await readPostImages(db, { download: photoDownloader(client) }).catch((err: Error) => {
            console.error("Lector de imágenes:", err.message);
            return images;
          });
          hot = await scoreHotPosts(db);
          notified = await notifyDealMatches(db, env.appUrl, transport, { photoFor: photoDownloader(client) });
          // Buscador de cupones (Cupones → Buscador): parte de Telegram con la cuenta ya conectada.
          await processCouponHunts(db, client).catch((err: Error) => console.error("Buscador de cupones:", err.message));
          huntsDone = true;
        });
      } catch (err) {
        console.error("Cuenta dedicada de Telegram:", (err as Error).message);
        reader.errors++;
      }
    }
    const talks = await summarizeHotTopics(db, env.appUrl, transport).catch((err: Error) => {
      console.error("Resúmenes:", err.message);
      return { summarized: 0, sent: 0 };
    });
    // Sin cuenta dedicada (o falló): igual se hace la parte de internet pendiente; la de Telegram se salta.
    if (!huntsDone) await processCouponHunts(db, undefined).catch((err: Error) => console.error("Buscador de cupones:", err.message));
    if (notified === undefined) {
      hot = await scoreHotPosts(db);
      notified = await notifyDealMatches(db, env.appUrl, transport);
    }
    // BIN: una sola vez se rellenan con los mensajes de los últimos 30 días (al final, para no atrasar los avisos).
    const bins = await backfillBinsOnce(db).catch(() => 0);
    if (bins) console.log(`BIN de descuentos bancarios recuperados de mensajes anteriores: ${bins}`);
    const prices = await backfillPrices(db).catch((err: Error) => (console.warn("Historial de precios:", err.message.slice(0, 160)), 0));
    if (prices) console.log(`Historial de precios: ${prices} precios recuperados de mensajes anteriores`);
    const stores = await fixBrandStoresOnce(db).catch((err: Error) => (console.warn("Tiendas:", err.message.slice(0, 160)), 0));
    if (stores) console.log(`Tiendas corregidas (eran marcas): ${stores}`);
    const cupones = await notifyProductCoupons(db, env.appUrl, transport).catch((err: Error) => (console.warn("Cupones de lo que sigue:", err.message.slice(0, 160)), 0));
    if (cupones) console.log(`Avisos de cupones para productos seguidos: ${cupones}`);
    const binAlerts = await notifyNewBins(db, env.appUrl, transport).catch(() => 0);
    if (binAlerts) console.log(`Avisos de BIN nuevos: ${binAlerts}`);
    console.log(`Radar: ${polled.channels} canales, ${polled.newPosts} mensajes nuevos, ${polled.errors} errores · cuenta dedicada: ${reader.chats} grupos, ${reader.newPosts} mensajes nuevos, ${reader.errors} errores · bot: ${bot.processed} · imágenes leídas: ${images.read} (${images.offers} ofertas) · destacadas: ${hot} · resúmenes: ${talks.summarized} (${talks.sent} avisados) · avisos: ${notified}`);
  } finally {
    await saveTraffic(db, "radar");
    await db.$client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
