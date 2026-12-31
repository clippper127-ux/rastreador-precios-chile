import type { AdapterContext } from "@rastreador/core";
import { config } from "dotenv";
import { eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createDb, type Database } from "./client";
import { bringHistory, historyPass, referenceHistory, saveRefs } from "./product-history";
import type { Transport } from "./alerts";
import { savePrices } from "./prices";
import { notifyProductCoupons } from "./product-coupons";
import { saveCoupons } from "./radar";
import * as schema from "./schema";
import { ensureTracked, recordCapture } from "./track";

/**
 * Prueba (solo base de DESARROLLO, SoloTodo simulado): historial previo al seguir un producto y fecha de los cupones.
 * Corre en una transacción que se revierte.
 *   pnpm --filter @rastreador/db exec tsx src/smoke-history.ts
 */
config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)), quiet: true });
const root = createDb(undefined, { max: 1 });
let ok = true;
const check = (name: string, cond: boolean, detail?: unknown) => {
  console.log(`${cond ? "✅" : "❌"} ${name}`, cond ? "" : (detail ?? ""));
  if (!cond) ok = false;
};
class Revert extends Error {}
const DAY = 86_400_000;
const n = Math.floor(Math.random() * 1e6) + 1e6;
const PARIS = `https://www.paris.cl/audifonos-sony-wh-ch720n-negro-${n}.html`;
const HITES = `https://www.hites.com/audifonos-sony-wh-ch720n-negro-${n}.html`;
const reg = (daysAgo: number, price: number) => ({ timestamp: new Date(Date.now() - daysAgo * DAY).toISOString(), is_available: true, normal_price: String(price), offer_price: String(price) });
const entity = (id: number, store: number, url: string, price: number) => ({ id, name: "Audífonos Sony WH-CH720N Negro", store, sku: null, ean: null, external_url: url, active_registry: { is_available: true, normal_price: String(price), offer_price: String(price) } });
let calls = 0;
const fake: AdapterContext = {
  fetch: async (u) => {
    calls++;
    const product = { id: 7, name: "Sony WH-CH720N", brand: { name: "Sony" } };
    if (u.includes("/products/browse/")) return Response.json({ results: [{ product_entries: [{ product }] }] });
    if (u.includes("/available_entities/")) return Response.json({ results: [{ product, entities: [entity(1, 11, PARIS, 69990), entity(2, 87, HITES, 74990)] }] });
    if (u.includes("/entities/1/")) return Response.json([reg(90, 89990), reg(60, 59990), reg(59, 59990), reg(20, 79990)]);
    if (u.includes("/entities/2/")) return Response.json([reg(100, 99990), reg(40, 49990)]);
    return new Response("", { status: 404 });
  },
} as AdapterContext;

async function run(db: Database) {
  const userId = randomUUID();
  await db.execute(sql`insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at, raw_user_meta_data)
    values (${userId}, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', ${`smoke-${userId.slice(0, 8)}@example.invalid`}, now(), now(), '{}'::jsonb)`);
  await db.execute(sql`insert into stores (id, name, domain, source_chain) values ('paris', 'Paris', 'paris.cl', '{server}'), ('hites', 'Hites', 'hites.com', '{server}') on conflict do nothing`);

  // Link pegado: sin id de SoloTodo ni título de la ficha.
  const url = PARIS.replace("www.", "");
  const { productId, listingId } = await ensureTracked(db, userId, { url, storeId: "paris", storeName: "Paris" });
  await recordCapture(db, listingId, { url, title: "Audífonos Sony WH-CH720N Negro", priceNormal: 69990, stockStatus: "in_stock" }, "server", null);
  await savePrices(db, [{ text: "Audífonos Sony WH-CH720N Negro\n$54.990", previewTitle: null, links: [url], storeLinks: [{ url, storeName: "Paris" }], postedAt: new Date(Date.now() - 12 * DAY) }]);
  await saveRefs(db, productId, [{ source: "registro", store: "Paris", day: "2026-11-28", price: 52990 }, { source: "registro", store: "Paris", day: "2126-01-01", price: 1 }]);
  const r = await bringHistory(db, productId, fake, 0);
  const snaps = await db.select().from(schema.priceSnapshots).where(eq(schema.priceSnapshots.listingId, listingId)).orderBy(schema.priceSnapshots.observedAt);
  check("Trae el historial de la tienda que sigue, antes de su primer precio", r.own === 3 && snaps.map((s) => s.priceNormal).join() === "89990,59990,79990,69990", { r, snaps: snaps.map((s) => s.priceNormal) });
  const refs = await referenceHistory(db, productId, [{ url, title: "Audífonos Sony WH-CH720N Negro", storeName: "Paris" }]);
  check("Suma otras tiendas, canales y el más bajo registrado", refs.map((x) => `${x.source}:${Math.min(...x.points.map((p) => p.price))}`).sort().join() === "canales:54990,registro:52990,solotodo:49990", refs);
  const before = calls;
  const again = await bringHistory(db, productId, fake, 0);
  const count = await db.select().from(schema.priceSnapshots).where(eq(schema.priceSnapshots.listingId, listingId));
  check("Repetir no duplica", again.own === 0 && count.length === 4 && calls > before, { again, n: count.length });
  const pass = await historyPass(db, fake, 1);
  check("El worker no repite los ya buscados", pass.products <= 1, pass);

  // Cupones para lo que sigue
  const chat = 800_000_000 + n;
  const canal = `c:smoke_seguido_${n}`;
  await db.insert(schema.dealChannels).values({ id: canal, kind: "channel", handle: `smokes_${n}`, title: "Prueba" });
  await db.insert(schema.dealSubscriptions).values({ userId, channelId: canal });
  const [mx] = (await db.execute(sql`select coalesce(max(id), 0)::int as m from deal_coupons`)) as unknown as { m: number }[];
  await db.execute(sql`update profiles set telegram_chat_id = ${chat}, coupon_alert_last_id = ${mx!.m} where id = ${userId}`);
  const got: string[] = [];
  const tr = { telegram: async () => {}, email: async () => {}, telegramRich: async (c: number, h: string) => void (c === chat && got.push(h)) } as unknown as Transport;
  let ext = 1;
  const publish = async (t: string) => {
    const [q] = await db.insert(schema.dealPosts).values({ channelId: canal, externalId: ext++, postedAt: new Date(), text: t }).returning();
    await saveCoupons(db, q!.id, canal, t, []);
  };
  check("Sin cupones nuevos no avisa", (await notifyProductCoupons(db, "https://app.test", tr)) === 0);
  await publish(`Paris: cupón ZZSI${n} 15% de descuento en toda la tienda`);
  await publish(`Paris: cupón ZZZAPA${n} 20% de descuento en zapatillas`);
  await publish(`Falabella: cupón ZZOTRA${n} 20% de descuento`);
  await notifyProductCoupons(db, "https://app.test", tr);
  check("Avisa solo el que sirve para el producto y la tienda", got.length === 1 && got[0]!.includes(`ZZSI${n}`) && !got[0]!.includes("ZZZAPA") && !got[0]!.includes("ZZOTRA") && got[0]!.includes("WH-CH720N"), got);
  await notifyProductCoupons(db, "https://app.test", tr);
  check("No lo repite", got.length === 1, got);
  await db.execute(sql`update profiles set coupon_alerts = false where id = ${userId}`);
  await publish(`Paris: cupón ZZNO${n} 30% de descuento`);
  await notifyProductCoupons(db, "https://app.test", tr);
  check("Apagado no avisa", got.length === 1, got);

  // Cupón en un mensaje viejo (fijado o editado)
  const channel = `c:smoke_cupon_${n}`;
  await db.insert(schema.dealChannels).values({ id: channel, kind: "channel", handle: `smoke_${n}`, title: "Prueba" });
  const old = new Date(Date.now() - 20 * DAY);
  const text = `Paris: cupón ZZVIEJO${n} 20% de descuento`;
  const [p] = await db.insert(schema.dealPosts).values({ channelId: channel, externalId: 1, postedAt: old, text }).returning();
  await saveCoupons(db, p!.id, channel, text, [], old);
  const coupon = async () => (await db.select().from(schema.dealCoupons).where(eq(schema.dealCoupons.code, `ZZVIEJO${n}`)))[0]!;
  check("Un cupón de un mensaje viejo no queda como visto hoy", Date.now() - (await coupon()).lastSeenAt.getTime() > 19 * DAY, await coupon());
  await saveCoupons(db, p!.id, channel, text, [], new Date());
  await saveCoupons(db, p!.id, channel, text, [], old);
  check("Si lo publican de nuevo, vale la fecha más nueva", Date.now() - (await coupon()).lastSeenAt.getTime() < DAY);
}

try {
  await root.transaction(async (tx) => {
    await run(tx as unknown as Database);
    throw new Revert();
  });
} catch (err) {
  if (!(err instanceof Revert)) throw err;
} finally {
  await root.$client.end();
}
console.log(ok ? "\n✅ Historial OK" : "\n❌ Falló");
process.exitCode = ok ? 0 : 1;
