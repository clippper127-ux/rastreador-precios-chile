import { config } from "dotenv";
import { sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createDb } from "./client";
import { ensureTracked, joinProductsByHand, ownedProducts, recordCapture, splitListing } from "./track";

/**
 * Prueba de unir tarjetas a mano y separar una tienda (crea 2 usuarios temporales @example.invalid y los borra).
 *   pnpm --filter @rastreador/db exec tsx src/smoke-join.ts
 */
config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)), quiet: true });
const db = createDb(undefined, { max: 1 });
const me = randomUUID();
const other = randomUUID();
let ok = true;
const check = (name: string, cond: boolean, detail?: unknown) => {
  console.log(`${cond ? "✅" : "❌"} ${name}`, detail ?? "");
  if (!cond) ok = false;
};
const stamp = Date.now() % 1_000_000_000;
const ref = (store: string, n: string) => ({ url: `https://${store}.cl/smoke-join-${stamp}-${n}.html`, storeId: store, storeName: store });
const stores = async (u: string) => (await ownedProducts(db, u)).map((o) => o.links.map((l) => l.storeId).sort().join("+")).sort();

try {
  for (const id of [me, other]) {
    await db.execute(sql`
      insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at, raw_user_meta_data)
      values (${id}, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
              ${`smoke-${id.slice(0, 8)}@example.invalid`}, now(), now(), '{}'::jsonb)`);
  }

  const a = await ensureTracked(db, me, ref("paris", "a"), { title: "Hervidor eléctrico smoke azul" });
  const b = await ensureTracked(db, me, ref("ripley", "b"), { title: "Tetera smoke" });
  await recordCapture(db, b.listingId, { url: ref("ripley", "b").url, title: "Tetera smoke", priceNormal: 17990, stockStatus: "in_stock" }, "manual", me);
  check("dos tarjetas al inicio", (await stores(me)).length === 2, await stores(me));

  check("no se puede unir tarjetas ajenas", "error" in (await joinProductsByHand(db, other, a.productId, b.productId)));

  const j = await joinProductsByHand(db, me, a.productId, b.productId);
  check("unir: queda la tarjeta actual con las dos tiendas", "productId" in j && j.productId === a.productId, await stores(me));

  const s = await splitListing(db, me, a.productId, b.listingId);
  check("separar: la tienda vuelve a una tarjeta propia", "productId" in s && (await stores(me)).join() === "paris,ripley", await stores(me));
  const [snaps] = (await db.execute(sql`select count(*)::int as n from price_snapshots where listing_id = ${b.listingId}`)) as unknown as { n: number }[];
  check("separar conserva el historial", snaps?.n === 1, snaps);
  check("no se separa la única tienda", "error" in (await splitListing(db, me, a.productId, a.listingId)));

  // Otra persona sigue la tarjeta A: A no puede desaparecer → se une al revés (A recibe la otra).
  await ensureTracked(db, other, ref("paris", "a"));
  const c = await ensureTracked(db, me, ref("falabella", "c"), { title: "Hervidor C smoke" });
  const r = await joinProductsByHand(db, me, c.productId, a.productId);
  check("si otra persona sigue la otra tarjeta, se une al revés", "productId" in r && r.productId === a.productId, r);
  check("la persona que también sigue A no pierde nada", (await stores(other)).length === 1, await stores(other));
  check("separar con otra persona siguiendo la tarjeta: no", "error" in (await splitListing(db, me, a.productId, c.listingId)));
} finally {
  for (const id of [me, other]) {
    await db.execute(sql`delete from products p where exists (select 1 from watches w where w.product_id = p.id and w.user_id = ${id})`);
    await db.execute(sql`delete from auth.users where id = ${id}`);
  }
  await db.execute(sql`delete from listings where url like ${`%smoke-join-${stamp}-%`}`);
  await db.$client.end();
}
console.log(ok ? "\n✅ Unir y separar OK" : "\n❌ Falló");
process.exitCode = ok ? 0 : 1;
