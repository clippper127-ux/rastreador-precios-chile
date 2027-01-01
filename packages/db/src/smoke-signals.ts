import { config } from "dotenv";
import { eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { RawPost } from "@rastreador/core";
import type { Transport } from "./alerts";
import { createDb, type Database } from "./client";
import { requestReply, requestsReply, unblockReply } from "./bot-replies";
import { backfillPrices, ownHistory } from "./prices";
import { ingestReaderChat, notifyDealMatches, savePinned, scoreHotPosts, updateEngagement } from "./radar";
import * as schema from "./schema";

/**
 * Prueba (solo base de DESARROLLO) del historial propio, los pedidos, las ediciones, los fijados y los BIN votados
 * en el grupo, con avisos falsos. Todo corre en una transacción que se revierte al final: no deja nada guardado.
 *   pnpm --filter @rastreador/db exec tsx src/smoke-signals.ts
 */
config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)), quiet: true });
const root = createDb(undefined, { max: 1 });
const userId = randomUUID();
const chatId = -1009000000000 - Math.floor(Math.random() * 1e6);
const channel = `u:${chatId}`;
const sent: string[] = [];
/** Solo cuentan los avisos de este usuario (la base puede tener otros con pedidos propios). */
const tgChat = 900_000_000 + Math.floor(Math.random() * 1e6);
const fake = { telegram: async () => {}, email: async () => {}, telegramRich: async (c: number, html: string) => void (c === tgChat && sent.push(html)) } as unknown as Transport;
const unknownStock = { checkStock: async () => ({ state: "unknown" as const }), cheaperElsewhere: async () => undefined };
const DAY = 86_400_000;
let ok = true;
const check = (name: string, cond: boolean, detail?: unknown) => {
  console.log(`${cond ? "✅" : "❌"} ${name}`, cond ? "" : (detail ?? ""));
  if (!cond) ok = false;
};

class Revert extends Error {}

async function run(db: Database) {
  let id = 0;
  const say = async (text: string, o: Partial<RawPost> & { ago?: number } = {}) => {
    const post: RawPost = { id: ++id, postedAt: new Date(Date.now() - (o.ago ?? 0)), text, links: [], ...o };
    await ingestReaderChat(db, { chatId, title: "Prueba señales" }, [post], id === 1 ? undefined : { lastPostId: id - 1 });
    return post;
  };
  const row = async (ext: number) => (await db.select().from(schema.dealPosts).where(sql`${schema.dealPosts.channelId} = ${channel} and ${schema.dealPosts.externalId} = ${ext}`))[0]!;

  await db.execute(sql`insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at, raw_user_meta_data)
    values (${userId}, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', ${`smoke-${userId.slice(0, 8)}@example.invalid`}, now(), now(), '{}'::jsonb)`);
  await db.execute(sql`update profiles set telegram_chat_id = ${tgChat}, radar_hot_level = 2 where id = ${userId}`);
  await say("hola");
  await db.execute(sql`update deal_subscriptions set created_at = now() - interval '90 days' where user_id = ${userId}`);

  // Historial
  const title = "Freidora de aire Oster 5 litros CKSTAF50 digital";
  const link = `https://prueba-${chatId * -1}.cl/producto/freidora-oster-5-litros`;
  for (const [ago, price] of [[60, "40.000"], [30, "35.000"], [10, "30.000"]] as const) await say(`${title}\n$${price}`, { links: [link], ago: ago * DAY });
  const p = await row((await say(`${title}\n$90.000 -> $20.000 (78% OFF)`, { links: [link] })).id);
  const h = (await ownHistory(db, [p])).get(p.id);
  check("Historial: mínimo, primera vez y días", h?.min === 30000 && h.firstPrice === 40000 && h.days === 3, h);
  check("Ficha corta guardada", p.title === title && p.priceNow === 20000 && p.priceKeys.length >= 1, p.title);
  await scoreHotPosts(db);
  const [m] = await db.select().from(schema.dealMatches).where(sql`${schema.dealMatches.postId} = ${p.id} and ${schema.dealMatches.userId} = ${userId}`);
  check("Con historial propio, la baja real se destaca", !!m?.hot && m.reasons[0]!.includes("bajo su precio más bajo"), m?.reasons);
  await notifyDealMatches(db, "https://app.test", fake, unknownStock);
  check("El aviso lo explica", sent.some((t) => t.includes("Más barato que nunca en tus canales")), sent);

  // Reenviados desde un grupo privado: siempre, aunque no sean de sus gustos
  sent.length = 0;
  await db.execute(sql`update profiles set radar_cats_exclude = '{perfumes}', radar_block_words = '{peluche}' where id = ${userId}`);
  const forward = (t: string, n: number, o: Partial<RawPost> = {}) => say(t, { links: [`https://prueba.cl/producto/reenviado-${n}`], privateFrom: "Grupo <VIP>", ...o });
  const push = () => notifyDealMatches(db, "https://app.test", fake, { ...unknownStock, cheaperElsewhere: async () => ({ storeId: "x", price: 1 }) });
  await forward("Perfume Armani Code Edt 125 ml\n$80.000 -> $42.990", 1);
  await forward("Peluche oso gigante 1 metro\n$20.000 -> $9.990", 2);
  await forward("Feliz año a todos", 3, { links: [] });
  await forward("⭐⭐⭐⭐⭐⭐\n Inscripción a VIP Premium! 🐰\n + de 400 tiendas oficiales\n✅ Canal de 40%, 60%, 80%\n✅ Canal de perfumes", 4);
  await say("Perfume Dior Sauvage Edt 100 ml\n$80.000 -> $70.000", { links: ["https://prueba.cl/producto/normal"] });
  await push();
  check("Reenviado privado: llega aunque la categoría esté silenciada; la publicidad del VIP no", sent.length === 1 && sent[0]!.includes("Reenviado de Grupo &lt;VIP&gt;") && sent[0]!.includes("Armani"), sent);
  await forward("Perfume Armani Code Edt 125 ml\n$80.000 -> $42.990", 1);
  await push();
  check("El mismo reenviado dos veces avisa una", sent.length === 1, sent);
  const names = ["Taladro Bosch", "Silla Gamer", "Notebook Acer", "Olla Tramontina", "Bicicleta Trek", "Parlante JBL", "Mochila Head", "Cafetera Oster", "Monitor LG", "Parka Lippi", "Zapatilla Puma", "Colchon Rosen"];
  for (const [i, n] of names.entries()) await forward(`${n} modelo oferta\n$90.000 -> $${30 + i}.990`, 10 + i);
  sent.length = 0;
  await push();
  const all = sent.join("\n");
  check("Muchos juntos: 7 sueltos y el resto en un resumen, sin perder ninguno", sent.length === 8 && names.every((n) => all.includes(n)) && sent.at(-1)!.includes("5 reenviados más"), { n: sent.length, last: sent.at(-1) });
  await push();
  check("No se repiten", sent.length === 8, sent.length);
  await db.execute(sql`update profiles set forward_alerts = false where id = ${userId}`);
  await forward("Perfume Versace Eros Edt 100 ml\n$80.000 -> $39.990", 40);
  await push();
  check("Apagado: vuelve a mandar el filtro", sent.length === 8, sent.slice(8));
  await db.execute(sql`update profiles set radar_cats_exclude = '{}', radar_block_words = '{}' where id = ${userId}`);

  // Tanda: muchos perfumes juntos en un solo mensaje, también con una palabra bloqueada
  const day = (n: number) => new Date(Date.now() - n * DAY).toLocaleDateString("es-CL", { day: "2-digit", month: "2-digit", year: "numeric" }).replace(/-/g, "/");
  const scents = ["Armani Stronger", "Dior Homme", "Versace Dylan", "Carolina Herrera 212", "Lattafa Asad", "Rabanne Invictus", "Azzaro Wanted"];
  await db.execute(sql`update profiles set radar_block_words = '{mujer}' where id = ${userId}`);
  await unblockReply(db, userId, ["perfumes"]);
  for (const [i, n] of scents.entries())
    await say(`Perfume Mujer ${n} Edt 100 ml\n\n$140.990 -> $${40 + i}.990 (70%)\n\nHistorial 📊\n$91.990 - ${day(8)}\n$140.990 - ${day(40)}\n$95.990 - ${day(60)}`, { links: [`https://prueba.cl/producto/tanda-${i}`] });
  sent.length = 0;
  await scoreHotPosts(db);
  await notifyDealMatches(db, "https://app.test", fake, unknownStock);
  const wave = sent.find((t) => t.includes("Muchas ofertas de Perfumes")) ?? "";
  check("Tanda: un solo mensaje con todos, el que más ahorra primero", sent.length === 1 && scents.every((n) => wave.includes(n)) && wave.indexOf("Armani") < wave.indexOf("Azzaro") && wave.includes("ahorras $51.000"), sent);
  await scoreHotPosts(db);
  await notifyDealMatches(db, "https://app.test", fake, unknownStock);
  check("Tanda: no se repite", sent.length === 1, sent.length);
  await db.execute(sql`update profiles set radar_block_words = '{}', radar_cats_always = '{}' where id = ${userId}`);

  // Otra tienda más barata: no se avisa
  sent.length = 0;
  const tv = await row((await say("Smart TV Samsung 50 pulgadas UN50U8000 modelo 2026\n$500.000 -> $300.000", { links: ["https://prueba.cl/producto/un50u8000"] })).id);
  const again = async (cheaper: boolean) => {
    await db.delete(schema.dealMatches).where(eq(schema.dealMatches.postId, tv.id));
    await db.insert(schema.dealMatches).values({ userId, postId: tv.id, reasons: ["🔥 Oferta destacada: prueba"], hot: true });
    await notifyDealMatches(db, "https://app.test", fake, { ...unknownStock, cheaperElsewhere: async () => (cheaper ? { storeId: "x", price: 250_000 } : undefined) });
  };
  await again(true);
  const none = sent.length;
  await again(false);
  check("Más barata en otra tienda: no avisa; si no, avisa", none === 0 && sent.length === 1, { none, sent });

  // Televisor a $1: mismo link ya avisado, solo quiere calzado y el cupo del día lleno. Igual llega.
  await db.execute(sql`update profiles set radar_cats_include = '{calzado}' where id = ${userId}`);
  const tele = (price: string) => `🤖 🐰#Falabella ✨💰 Dscto. 99%\nLED LG 65" UHD 65UA8050 / Ultra HD 4K / Smart TV | 🔍\n\n$439.990 ->  ${price} (99%)\n\nHistorial 📊\n$439.990 - 20/12/2026\n$449.990 - 28/11/2026`;
  const normal = await row((await say(tele("$399.990"), { links: ["https://prueba.cl/producto/65ua8050"] })).id);
  await db.insert(schema.dealMatches).values({ userId, postId: normal.id, reasons: ["🔥 Oferta destacada: prueba"], hot: true, notifiedAt: new Date(), sentAt: new Date() }).onConflictDoNothing();
  sent.length = 0;
  await say(tele("$1"), { links: ["https://prueba.cl/producto/65ua8050"] });
  await scoreHotPosts(db);
  await notifyDealMatches(db, "https://app.test", fake, unknownStock);
  check("Televisor a $1: llega aunque el link ya se haya avisado", sent.length === 1 && sent[0]!.includes("<b>$1</b>") && sent[0]!.includes("error de precio"), sent);
  await db.execute(sql`update profiles set radar_block_words = '{tv}' where id = ${userId}`);
  sent.length = 0;
  await say(tele("$1").replaceAll("65", "75"), { links: ["https://prueba.cl/producto/75ua8050"] });
  await scoreHotPosts(db);
  await notifyDealMatches(db, "https://app.test", fake, unknownStock);
  check("Televisor a $1 con la palabra bloqueada: no llega", sent.length === 0, sent);
  await db.execute(sql`update profiles set radar_block_words = '{}', radar_cats_include = '{}' where id = ${userId}`);

  // Pedido
  const asked = await requestReply(db, userId, { query: "Freidora", maxPrice: 25000 });
  check("Pedido: confirma y muestra lo que ya salió", asked.html.includes("freidora bajo $25.000") && asked.html.includes("$20.000"), asked.html);
  sent.length = 0;
  await say("Freidora de aire Philips 4 litros HD9252\n$24.990", { links: ["https://prueba.cl/producto/philips-hd9252"] });
  await say("Freidora de aire Thomas 7 litros TH-AF70\n$54.990", { links: ["https://prueba.cl/producto/thomas-af70"] });
  await notifyDealMatches(db, "https://app.test", fake, unknownStock);
  check("Pedido: avisa solo la que cumple el precio", sent.length === 1 && sent[0]!.includes("Philips") && sent[0]!.includes("Pediste"), sent);
  check("Pedido: /avisos lo lista", (await requestsReply(db, userId)).html.includes("freidora"));

  // Ediciones y señales
  const live = await say("Mouse gamer Logitech G203 negro\n$19.990", { links: ["https://prueba.cl/producto/g203"], views: 100 });
  await updateEngagement(db, channel, [{ ...live, edited: true, text: "Mouse gamer Logitech G203 negro\n$14.990", views: 900, forwards: 12, badReactions: 2, reactions: 3 }]);
  const e = await row(live.id);
  check("Edición: precio nuevo", e.priceNow === 14990 && e.prices[0] === 14990, e.priceNow);
  check("Vistas, reenvíos y 👎", e.views === 900 && e.forwards === 12 && e.badReactions === 2 && e.reactions === 3, e);
  await updateEngagement(db, channel, [{ ...live, edited: true, text: "❌ AGOTADO\nMouse gamer Logitech G203 negro\n$14.990" }]);
  check("Edición: agotado", (await row(live.id)).flags.includes("agotada"));

  // Fijados
  await savePinned(db, chatId, [live]);
  const pinned = (await row(live.id)).pinned;
  await savePinned(db, chatId, []);
  check("Fijar y desfijar", pinned && !(await row(live.id)).pinned);

  // BIN
  const bin = `4${String(Math.floor(Math.random() * 1e5)).padStart(5, "1")}`;
  const q = await say("alguien tiene los 6 primeros digitos de bci para varsovienne?");
  const a = await say(`${bin} 30%`, { replyTo: q.id });
  await say("me sirvió, gracias!!", { replyTo: a.id });
  await say("a mi no me funcionó");
  await say("te paso el dato mañana");
  const [b] = await db.select().from(schema.dealBins).where(eq(schema.dealBins.bin, bin));
  check("BIN: votos del grupo", b?.groupYes === 1 && b.groupNo === 1, b);

  // Rescate de mensajes antiguos: recorre todo una vez y no se repite.
  await backfillPrices(db, 30_000);
  const [state] = await db.select().from(schema.botState).where(eq(schema.botState.id, "precios_v1"));
  check("Rescate del historial: termina y no se repite", state?.lastUpdateId === -1 && (await backfillPrices(db, 1000)) === 0, state);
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
console.log(ok ? "\n✅ Señales OK" : "\n❌ Falló");
process.exitCode = ok ? 0 : 1;
