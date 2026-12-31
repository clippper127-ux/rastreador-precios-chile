import { solotodoSearch } from "@rastreador/core";
import { createDb, schema, type Database } from "@rastreador/db";
import { bringHistory, referenceHistory } from "@rastreador/db/product-history";
import { sql } from "drizzle-orm";
import { env } from "./env";

/*
 * Diagnóstico del historial previo con SoloTodo real (`pnpm --filter @rastreador/worker sites:probe`): productos públicos
 * de ejemplo, en una transacción que se revierte (no guarda nada). Los registros son públicos: nada de lo que sigue alguien.
 */
const db = createDb(env.databaseUrl, { max: 1 });
const ctx = {
  fetch: (u: string, i?: RequestInit) =>
    fetch(u, { ...i, headers: { "user-agent": env.userAgent, ...(i?.headers as Record<string, string>) }, signal: AbortSignal.timeout(15_000) }),
};
class Revert extends Error {}

try {
  for (const q of ["audifonos sony wh-ch720n", "smart tv samsung 55 u8000", "notebook lenovo ideapad slim 3"]) {
    const offers = (await solotodoSearch(q, ctx, 6)).filter((o) => o.sellerType !== "third_party");
    // Como si se pegara el link de UNA tienda, sin su id de SoloTodo.
    const pick = offers.find((o) => o.storeId === "hites" || o.storeId === "abcdin") ?? offers[0];
    if (!pick) {
      console.log(`# ${q}: sin ofertas`);
      continue;
    }
    await db
      .transaction(async (tx) => {
        const t = tx as unknown as Database;
        const [p] = await t.insert(schema.products).values({ canonicalName: pick.title }).returning();
        const [l] = await t.insert(schema.listings).values({ productId: p!.id, storeId: pick.storeId, url: pick.url, title: pick.title }).onConflictDoNothing().returning();
        if (!l) throw new Revert();
        const ms = Date.now();
        const r = await bringHistory(t, p!.id, ctx);
        const [s] = (await t.execute(
          sql`select count(*)::int as n, min(observed_at)::date::text as desde, min(price_normal) as minimo from price_snapshots where listing_id = ${l.id}`,
        )) as unknown as Record<string, unknown>[];
        const refs = await referenceHistory(t, p!.id, [{ url: l.url, title: l.title, storeName: pick.storeId }]);
        const others = refs.map((x) => `${x.name}: ${x.points.length} desde ${x.points[0]?.day}, mín $${Math.min(...x.points.map((y) => y.price))}`).join(" | ");
        console.log(`# ${pick.title.slice(0, 60)} en ${pick.storeId}: ${JSON.stringify(r)} en ${Date.now() - ms} ms · propio ${JSON.stringify(s)} · otras ${others || "ninguna"}`);
        throw new Revert();
      })
      .catch((e: Error) => {
        if (!(e instanceof Revert)) console.log(`# ${q}: error ${e.message.slice(0, 160)}`);
      });
  }
} finally {
  await db.$client.end();
}
