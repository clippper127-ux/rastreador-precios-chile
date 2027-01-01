import { createDb, schema } from "@rastreador/db";
import { deliverPendingAlerts, httpTransport } from "@rastreador/db/alerts";
import { checkUsage, saveTraffic } from "@rastreador/db/usage";
import { falabellaPass } from "@rastreador/db/falabella";
import { googlePricesPass } from "@rastreador/db/google-prices";
import { refreshSentDeals } from "@rastreador/db/live-deals";
import { checkCollectionBudgets } from "@rastreador/db/collections";
import { notifyDealMatches, pollPublicChannels } from "@rastreador/db/radar";
import { historyPass } from "@rastreador/db/product-history";
import { soloTodoPass } from "@rastreador/db/solotodo";
import { processTelegramUpdates } from "@rastreador/db/telegram";
import { eq, sql } from "drizzle-orm";
import { env } from "./env";
import { ping } from "./healthcheck";
import { runPass } from "./pass";

/** Una pasada del worker (`pnpm worker:once`). La usa el cron de GitHub Actions y el modo local. */
async function main() {
  await ping("start");
  const db = createDb(env.databaseUrl, { max: 4 });
  const [run] = await db.insert(schema.fetchRuns).values({ runner: env.runner }).returning();

  try {
    const summary = await runPass(db);

    // Tiendas que bloquean al servidor (Falabella, Paris, Ripley, Lider…): precio vía la API pública de SoloTodo.
    let solotodo = { refreshed: 0, changed: 0, resolved: 0, history: 0, errors: 0 };
    try {
      solotodo = await soloTodoPass(db, {
        fetch: (u, init) =>
          fetch(u, { ...init, headers: { "user-agent": env.userAgent, ...(init?.headers as Record<string, string>) }, signal: AbortSignal.timeout(15_000) }),
      });
    } catch (err) {
      console.warn("SoloTodo no disponible:", (err as Error).message);
    }

    // Historial previo de productos recién seguidos (o de antes, si nunca se buscó).
    const previo = await historyPass(db, {
      fetch: (u, init) => fetch(u, { ...init, headers: { "user-agent": env.userAgent, ...(init?.headers as Record<string, string>) }, signal: AbortSignal.timeout(15_000) }),
    }).catch((err: Error) => (console.warn("Historial previo:", err.message.slice(0, 160)), { products: 0, points: 0, errors: 1 }));

    // Productos de Falabella que SoloTodo no tiene (ropa, hogar…): precio desde su buscador.
    let falabella = { refreshed: 0, changed: 0, missing: 0, errors: 0 };
    try {
      falabella = await falabellaPass(db, {
        fetch: (u, init) =>
          fetch(u, { ...init, headers: { "user-agent": env.userAgent, "accept-language": "es-CL,es;q=0.9", ...(init?.headers as Record<string, string>) }, signal: AbortSignal.timeout(15_000) }),
      });
    } catch (err) {
      console.warn("Falabella (buscador) no disponible:", (err as Error).message);
    }

    // Lo que sigue sin precio fresco (Paris, Lider…): una vez al día desde Google Shopping, con la clave de cada persona.
    let google = { products: 0, refreshed: 0, changed: 0, missing: 0, errors: 0 };
    try {
      google = await googlePricesPass(db);
    } catch (err) {
      console.warn("Google Shopping no disponible:", (err as Error).message.slice(0, 160));
    }

    // Mensajes nuevos al bot (vinculaciones, links reenviados) y alertas pendientes.
    let bot = { processed: 0, linked: 0, tracked: 0 };
    if (env.telegramToken) {
      try {
        bot = await processTelegramUpdates(db, { token: env.telegramToken, appUrl: env.appUrl });
      } catch (err) {
        console.warn("Telegram no disponible:", (err as Error).message);
      }
    }
    const deliveryCfg = {
      appUrl: env.appUrl,
      telegramToken: env.telegramToken,
      resendApiKey: env.resendApiKey,
      resendFrom: env.resendFrom,
    };
    const delivery = await deliverPendingAlerts(db, deliveryCfg);

    // Radar de ofertas: canales públicos de Telegram (los grupos llegan por el bot, arriba).
    let radar = { channels: 0, newPosts: 0, errors: 0, notified: 0 };
    try {
      radar = { ...(await pollPublicChannels(db)), notified: 0 };
      radar.notified = await notifyDealMatches(db, env.appUrl, httpTransport(deliveryCfg));
    } catch (err) {
      console.warn("Radar no disponible:", (err as Error).message);
    }
    // Radar → Enviadas: ¿siguen vivas las ofertas que se mandaron esta semana?
    let live = { checked: 0, alive: 0, up: 0, out: 0, unknown: 0 };
    try {
      live = await refreshSentDeals(db, {
        fetch: (u, init) =>
          fetch(u, { ...init, headers: { "user-agent": env.userAgent, "accept-language": "es-CL,es;q=0.9", ...(init?.headers as Record<string, string>) }, signal: AbortSignal.timeout(15_000) }),
      });
    } catch (err) {
      console.warn("Revisión de ofertas enviadas:", (err as Error).message);
    }
    await checkUsage(db, env.appUrl, httpTransport(deliveryCfg)).catch((err: Error) => console.warn("Consumo:", err.message.slice(0, 160)));
    const listsNotified = await checkCollectionBudgets(db, env.appUrl, httpTransport(deliveryCfg));
    await db
      .update(schema.fetchRuns)
      .set({
        finishedAt: sql`now()`,
        listingsChecked: summary.checked,
        snapshotsInserted: summary.snapshots,
        errors: summary.errors,
        summary: { ...summary, solotodo, falabella, google, bot, delivery, radar, live, listsNotified },
      })
      .where(eq(schema.fetchRuns.id, run!.id));

    // Sin URLs ni nombres de producto en el log: los logs de Actions pueden ser visibles.
    console.log(
      `Pasada ${env.runner}: ${summary.claimed} reclamados, ${summary.checked} revisados, ` +
        `${summary.snapshots} cambios, ${summary.errors} errores` +
        (summary.blockedStores.length ? `, bloqueadas: ${summary.blockedStores.join(", ")}` : ""),
    );
    console.log(`  solotodo: ${solotodo.refreshed} actualizados, ${solotodo.resolved} enlazados, ${solotodo.history} puntos de historial, ${solotodo.changed} cambios, ${solotodo.errors} errores`);
    console.log(`  historial previo: ${previo.products} productos, ${previo.points} puntos, ${previo.errors} errores`);
    console.log(`  falabella (buscador): ${falabella.refreshed} actualizados, ${falabella.changed} cambios, ${falabella.missing} no encontrados, ${falabella.errors} errores`);
    console.log(`  google shopping: ${google.products} productos, ${google.refreshed} precios actualizados, ${google.changed} cambios, ${google.missing} sin esa tienda, ${google.errors} errores`);
    console.log(`  alertas: ${delivery.sent} enviadas, ${delivery.failed} fallidas · bot: ${bot.processed} mensajes · radar: ${radar.channels} canales, ${radar.newPosts} mensajes nuevos, ${radar.notified} avisos`);
    console.log(`  ofertas enviadas: ${live.checked} revisadas, ${live.alive} siguen, ${live.up} subieron, ${live.out} agotadas, ${live.unknown} sin confirmar`);
    for (const [store, s] of Object.entries(summary.byStore)) console.log(`  ${store}: ${s.ok} ok, ${s.errors} errores`);
    await ping(summary.errors > 0 && summary.checked === 0 ? "fail" : "success", JSON.stringify(summary));
  } catch (err) {
    await db
      .update(schema.fetchRuns)
      .set({ finishedAt: sql`now()`, errors: 1, summary: { error: (err as Error).message } })
      .where(eq(schema.fetchRuns.id, run!.id));
    await ping("fail", (err as Error).stack);
    throw err;
  } finally {
    await saveTraffic(db, "precios");
    await db.$client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
