import { config } from "dotenv";
import { eq, like, sql } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { createDb, type Database } from "./client";
import { searchRadar } from "./coupon-hunt";
import { fixBrandStoresOnce, saveCoupons } from "./radar";
import * as schema from "./schema";

/**
 * Prueba (solo base de DESARROLLO): "L'Oréal Paris" no es la tienda Paris. Corre en una transacción que se revierte.
 *   pnpm --filter @rastreador/db exec tsx src/smoke-brands.ts
 */
config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)), quiet: true });
const root = createDb(undefined, { max: 1 });
let ok = true;
const check = (name: string, cond: boolean, detail?: unknown) => {
  console.log(`${cond ? "✅" : "❌"} ${name}`, cond ? "" : (detail ?? ""));
  if (!cond) ok = false;
};
class Revert extends Error {}

async function run(db: Database) {
  const channel = "c:smoke_marcas";
  await db.insert(schema.dealChannels).values({ id: channel, kind: "channel", handle: "smoke_marcas", title: "Prueba marcas" });
  let ext = 1;
  const post = async (text: string) => {
    const [p] = await db.insert(schema.dealPosts).values({ channelId: channel, externalId: ext++, postedAt: new Date(), text }).returning();
    await saveCoupons(db, p!.id, channel, text, []);
    return p!;
  };
  const coupon = async (code: string) => (await db.select().from(schema.dealCoupons).where(eq(schema.dealCoupons.code, code)))[0];
  const cream = await post("Cupón: ZZCREMA20 20% de descuento en L'Oréal Paris");
  await post("Paris: cupón ZZROPA30 30% de descuento en ropa");
  check("El cupón de la marca queda sin tienda", (await coupon("ZZCREMA20"))?.store === null, await coupon("ZZCREMA20"));
  check("El de la tienda queda en Paris", (await coupon("ZZROPA30"))?.store === "Paris");
  const codes = (await searchRadar(db, "Paris")).flatMap((x) => ("code" in x ? [x.code] : []));
  check("Buscar cupones de Paris no trae la marca", codes.includes("ZZROPA30") && !codes.includes("ZZCREMA20"), codes.filter((c) => c.startsWith("ZZ")));

  // Lo guardado antes con la tienda equivocada
  await db.update(schema.dealCoupons).set({ store: "Paris", storeKey: "Paris" }).where(eq(schema.dealCoupons.code, "ZZCREMA20"));
  await db.update(schema.dealPosts).set({ store: "Paris" }).where(eq(schema.dealPosts.id, cream.id));
  const fixed = await fixBrandStoresOnce(db);
  const [p] = await db.select({ store: schema.dealPosts.store }).from(schema.dealPosts).where(eq(schema.dealPosts.id, cream.id));
  check("Corrige lo ya guardado", fixed >= 2 && (await coupon("ZZCREMA20"))?.store === null && p?.store === null, { fixed, p });
  check("Y no toca la tienda real", (await coupon("ZZROPA30"))?.store === "Paris" && (await fixBrandStoresOnce(db)) === 0);
  const [n] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.dealCoupons).where(like(schema.dealCoupons.code, "ZZ%"));
  check("Sin cupones perdidos ni repetidos", n?.n === 2, n);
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
console.log(ok ? "\n✅ Marcas OK" : "\n❌ Falló");
process.exitCode = ok ? 0 : 1;
