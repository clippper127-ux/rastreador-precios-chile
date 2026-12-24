import { couponFor, parseJudge, parseShoppingLine } from "@rastreador/core";
import { createDb, schema } from "@rastreador/db";
import { activeCoupons, judgeDeal } from "@rastreador/db/judge";
import { compareShopping, groceryName, shoppingLookup } from "@rastreador/db/shopping";
import { pendingTraffic, usageReport } from "@rastreador/db/usage";
import { eq } from "drizzle-orm";
import { env } from "./env";

/*
 * Diagnóstico de la lista de compras, "¿conviene?" y el consumo (`pnpm --filter @rastreador/worker market:probe`),
 * con ejemplos genéricos. Los registros son públicos: solo productos de tiendas y totales, nunca mensajes ni grupos.
 */
const db = createDb(env.databaseUrl, { max: 3 });
try {
  const lines = ["2 leche descremada 1 litro", "arroz", "detergente ariel 3 litros", "papel higienico", "aceite maravilla 1 litro", "pañales pampers", "azucar", "atun"];
  const items = lines.map((l) => parseShoppingLine(l)!);
  let t = Date.now();
  const c = await compareShopping(items, shoppingLookup(db), { budgetMs: 40_000 });
  console.log(`# COMPRAS ${items.length} cosas en ${Date.now() - t} ms · fallaron: ${c.failed.map(groceryName).join(",") || "ninguna"} · pendientes: ${c.pending.length}`);
  for (const s of c.summary.stores) console.log(`#   ${groceryName(s.store)}: $${s.total} (${s.found}) falta: ${s.missing.join(", ")}`);
  console.log(`#   repartir ahorra $${c.summary.splitSaves} · en ninguna: ${c.summary.nowhere.join(", ") || "-"}`);
  for (const r of c.rows) console.log(`#   ${r.name}: ${Object.entries(r.picks).map(([s, p]) => `${groceryName(s)} $${p.price} ${p.title.slice(0, 45)}${p.otherSize ? ` [${p.otherSize}]` : ""}`).join(" | ")}`);

  const [sub] = await db.select({ userId: schema.dealSubscriptions.userId }).from(schema.dealSubscriptions).where(eq(schema.dealSubscriptions.enabled, true)).limit(1);
  const coupons = sub ? await activeCoupons(db, sub.userId) : [];
  console.log(`# CUPONES vigentes con tienda: ${coupons.length}, tiendas distintas: ${new Set(coupons.map((x) => x.store)).size}`);
  for (const text of ["¿conviene freidora de aire oster digital taf90 9 l a 89.990?", "¿conviene iphone 15 128gb a 650.000?", "¿conviene parlante jbl flip 7 a 94.990?", "¿conviene audifonos sony wh-ch720n a 49.990?"]) {
    if (!sub) break;
    t = Date.now();
    const j = await judgeDeal(db, sub.userId, { text, urls: [], ...parseJudge(text)! });
    console.log(`# CONVIENE ${text} → ${j.level}: ${j.headline} (${Date.now() - t} ms) · otras: ${j.others.slice(0, 4).map((o) => `${o.store} $${o.price}`).join(", ") || "-"} · historial: ${j.history ? `$${j.history.min} en ${j.history.days} días` : "-"} · cupón: ${couponFor({ title: j.title!, price: j.price, store: "Falabella" }, coupons) ? "sí" : "no"}`);
  }
  console.log(`# TRÁFICO contado en esta prueba: ${Math.round(pendingTraffic() / 1024)} KB`);
  const u = await usageReport(db);
  console.log(`# CONSUMO base ${Math.round(u.dbBytes / 1e6)} MB, medido ${Math.round(u.last30 / 1e6)} MB en ${u.days} días`);
} finally {
  await db.$client.end();
}
