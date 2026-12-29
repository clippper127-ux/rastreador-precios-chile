import { config } from "dotenv";
import { sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { deliverPendingAlerts, httpTransport } from "./alerts";
import { createDb } from "./client";
import { createHunt, queueDailyHunts } from "./coupon-hunt";
import { ingestGroupMessage, enableGroupRadar, notifyDealMatches, scoreHotPosts } from "./radar";
import { handleUpdate, notifyFinishedHunts, processTelegramUpdates, webhookSecret, type TgUpdate } from "./telegram";
import { ensureTracked, recordCapture } from "./track";

/**
 * Prueba del bot de punta a punta (solo base de DESARROLLO) con un Telegram simulado: comandos, botones, gustos,
 * repetidos, precio objetivo, avisos de cupones y webhook. No sale nada a internet. Borra todo al final.
 *   DATABASE_URL=postgres://...base-de-pruebas pnpm --filter @rastreador/db exec tsx src/smoke-bot.ts
 */
config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)), quiet: true });
if (!/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")) throw new Error("Solo contra una base local.");
const db = createDb(undefined, { max: 2 });
const token = "1:prueba";
const cfg = { token, appUrl: "https://app.test" };
const userId = randomUUID();
const chat = 700_000_000 + Math.floor(Math.random() * 1e6);
const group = -1_000_000_000_000 - Math.floor(Math.random() * 1e6);

type Call = { method: string; body: Record<string, unknown> };
let calls: Call[] = [];
let hook = { url: "", pending_update_count: 0, last_error_date: 0, allowed_updates: [] as string[] };
let webOk = true;
globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
  if (url === "https://app.test/api/telegram")
    return json({}, webOk && new Headers(init?.headers).get("x-telegram-bot-api-secret-token") === webhookSecret(token) ? 200 : 401);
  if (!url.startsWith("https://api.telegram.org/")) return json({}, 404);
  const method = url.split("/").pop()!;
  const body =
    init?.body instanceof FormData
      ? Object.fromEntries([...init.body.entries()].map(([k, v]) => [k, k === "reply_markup" ? JSON.parse(String(v)) : v]))
      : (JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
  calls.push({ method, body });
  if (method === "getWebhookInfo") return json({ ok: true, result: hook });
  if (method === "setWebhook") hook = { ...hook, url: String(body.url), allowed_updates: body.allowed_updates as string[], pending_update_count: 0 };
  if (method === "deleteWebhook") hook = { ...hook, url: "" };
  return json({ ok: true, result: method === "getUpdates" ? [] : true });
}) as typeof fetch;

let ok = true;
const check = (name: string, cond: boolean, detail?: unknown) => {
  console.log(`${cond ? "✅" : "❌"} ${name}`, cond ? "" : (detail ?? ""));
  if (!cond) ok = false;
};
let upd = Date.now();
const texts = () => calls.filter((c) => c.method === "sendMessage" || c.method === "sendPhoto").map((c) => String(c.body.text ?? c.body.caption));
const say = async (text: string, from = chat) => {
  calls = [];
  await handleUpdate(db, cfg, { update_id: ++upd, message: { message_id: 1, chat: { id: from, type: "private" }, text } } as TgUpdate);
  return texts().join("\n---\n");
};
const press = async (data: string, from = chat) => {
  calls = [];
  await handleUpdate(db, cfg, { update_id: ++upd, callback_query: { id: "1", from: { id: from }, message: { message_id: 9, chat: { id: from, type: "private" } }, data } });
  return texts().join("\n---\n");
};

try {
  await db.execute(sql`
    insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at, raw_user_meta_data)
    values (${userId}, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', ${`smoke-${userId.slice(0, 8)}@example.invalid`}, now(), now(), '{}'::jsonb)`);
  await db.execute(sql`insert into profiles (id) values (${userId}) on conflict do nothing`);
  await db.execute(sql`insert into stores (id, name, domain, source_chain) values ('paris', 'Paris', 'paris.cl', '{server}') on conflict do nothing`);

  check("Chat sin vincular no ve nada", (await say("/lista")).includes("vincula tu cuenta"));
  check("Botón desde un chat sin vincular", (await press("lista")).includes("no está vinculado"));
  await db.execute(sql`update profiles set telegram_link_code = 'codigo123', telegram_link_expires_at = now() + interval '5 min' where id = ${userId}`);
  check("/start vincula y muestra la ayuda", (await say("/start codigo123")).includes("Esto puedo hacer"));

  // Lista, link y precio objetivo
  check("/lista vacía", (await say("/lista")).includes("Todavía no sigues"));
  const url = `https://www.paris.cl/audifonos-sony-prueba-${Date.now() % 1e9}999.html`;
  const r = await say(`avísame bajo 100.000 ${url}`);
  check("Link + 'avísame bajo' sigue y pone objetivo", r.includes("Siguiendo en Paris") && r.includes("$100.000"), r);
  await say(url);
  const btn = JSON.stringify(calls.find((c) => c.method === "sendMessage")?.body.reply_markup ?? "");
  const productId = btn.match(/obj:([0-9a-f-]{36})/)?.[1] ?? "";
  check("Al seguir ofrece poner precio objetivo", !!productId, btn);
  await press(`obj:${productId}`);
  check("Responde con el precio", (await say("90 lucas")).includes("$90.000"));
  check("La pregunta vale una vez", !(await say("80.000")).includes("te aviso cuando"));
  const { listingId } = await ensureTracked(db, userId, { url: url.replace("www.", ""), storeId: "paris", storeName: "Paris" });
  const cap = (p: number) => ({ url, title: "Audífonos Sony WH-1000XM5 & más", priceNormal: 150000, priceOffer: p, stockStatus: "in_stock" as const });
  await recordCapture(db, listingId, cap(120000), "server", userId);
  const list = await say("/lista");
  check("/lista muestra precio, tienda y escapa HTML", list.includes("$120.000") && list.includes("Paris") && list.includes("&amp;"), list);
  check("Texto libre busca en la lista", (await say("sony")).includes("Sigues 1"));
  check("Comodines de búsqueda son literales", (await say("%%")).includes("No tengo nada"));
  check("Un número largo no se repite", !(await say("4567 8912 3456 7890")).includes("4567"));

  // Palabras que no quiere
  const words = async () => ((await db.execute(sql`select to_json(radar_block_words) as w from profiles where id = ${userId}`)) as unknown as { w: string[] }[])[0]!.w;
  check("/bloquear sin palabras explica cómo", (await say("/bloquear")).includes("/bloquear peluche"));
  check("/bloquear agrega varias", (await say("/bloquear Peluches, mouse pad")).includes("no más ofertas con") && (await words()).join() === "peluches,mouse pad", await words());
  check("No repite en singular", (await say("/bloquear peluche")).includes("Ya la tenías") && (await words()).length === 2, await words());
  check("En lenguaje normal", (await say("no quiero ver perfumes")).includes("perfumes") && (await words()).length === 3, await words());
  await press("sipal:mouse pad");
  check("El botón la quita", (await words()).join() === "peluches,perfumes", await words());
  check("/desbloquear la quita, no la agrega", (await say("/desbloquear perfume")).includes("Vuelvo a mostrarte") && (await words()).join() === "peluches", await words());

  // Radar: repetidas, gustos y votos
  await enableGroupRadar(db, userId, group, "Ofertas de prueba");
  await db.execute(sql`update deal_subscriptions set created_at = now() - interval '1 hour' where user_id = ${userId}`);
  let ext = 0;
  const post = (text: string) => ingestGroupMessage(db, group, { id: ++ext, postedAt: new Date(), text, links: [`https://tienda.test/p/${ext}`] });
  const deliver = async () => {
    calls = [];
    await scoreHotPosts(db);
    await notifyDealMatches(db, cfg.appUrl, httpTransport({ appUrl: cfg.appUrl, telegramToken: token }));
    return calls.filter((c) => (c.method === "sendMessage" || c.method === "sendPhoto") && Number(c.body.chat_id) === chat);
  };
  await post("🚨 ERROR DE PRECIO 🚨 Peluche Stitch gigante 80 cm a $990");
  check("Una oferta con palabra bloqueada no llega", (await deliver()).length === 0);
  await post("🚨 ERROR DE PRECIO 🚨 Notebook Lenovo Ideapad Slim a $99.990");
  await post("Corran! error de precio, notebook Lenovo Ideapad Slim $99.990 en otra tienda");
  let out = await deliver();
  check("El mismo producto en dos mensajes llega una vez", out.length === 1, texts());
  check("Trae 👍 / 👎", JSON.stringify(out[0]?.body.reply_markup ?? "").includes("no:"), out[0]?.body);
  await post("error de precio notebook Lenovo Ideapad Slim $79.990");
  check("Si bajó de precio, llega de nuevo", (await deliver()).length === 1, texts());
  await post("🚨 ERROR DE PRECIO Labial Maybelline Superstay mate a $1.990");
  out = await deliver();
  const id = JSON.stringify(out[0]?.body.reply_markup ?? "").match(/no:(\d+)/)?.[1];
  const no = await press(`no:${id}`);
  const opts = JSON.stringify(calls.at(-1)?.body.reply_markup ?? "");
  check("👎 ofrece silenciar", no.includes("menos como esa") && opts.includes("nocat:belleza") && opts.includes("nopal:labial") && !opts.includes("maybelline") && opts.includes("nocanal:"), opts);
  await post("ERROR DE PRECIO Labial Maybelline Superstay mate rojo intenso a $900");
  check("Algo parecido a lo rechazado no llega", (await deliver()).length === 0, texts());
  await press("nocat:belleza");
  await press("gusto:tecnologia");
  check("/gustos edita el mismo mensaje", calls.some((c) => c.method === "editMessageReplyMarkup" && JSON.stringify(c.body).includes("✅ Tecnología")));
  const [prefs] = (await db.execute(sql`select to_json(radar_cats_include) i, to_json(radar_cats_exclude) e from profiles where id = ${userId}`)) as unknown as { i: string[]; e: string[] }[];
  check("Guarda los gustos", prefs?.i.join() === "tecnologia" && prefs.e.join() === "belleza", prefs);
  await post("ERROR DE PRECIO Sábanas king 300 hilos a $2.990");
  check("Fuera de los gustos no llega", (await deliver()).length === 0, texts());
  const deals = await say("/ofertas");
  check("/ofertas sin repetidas ni rechazadas", (deals.match(/Lenovo/gi) ?? []).length === 1 && !deals.includes("Maybelline"), deals);
  check("Voto de otra persona o inválido no hace nada", (await press("si:999999999")) === "" && (await press("si:1 or 1=1")) === "");

  // Cupones
  await post("Paris: cupón SONYPARIS15 15% de descuento en audio");
  const cup = await say("/cupones paris");
  check("/cupones filtra y ofrece buscar", cup.includes("SONYPARIS15") && JSON.stringify(calls).includes("buscar:paris"), cup);
  calls = [];
  await recordCapture(db, listingId, cap(80000), "server", userId);
  await deliverPendingAlerts(db, { appUrl: cfg.appUrl, telegramToken: token });
  check("La baja de precio trae el cupón de la tienda", texts().some((t) => t.includes("$80.000") && t.includes("SONYPARIS15")), texts());

  // Avisos de búsquedas que terminan después
  const noon = new Date();
  noon.setUTCHours(17, 0, 0, 0);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago" }).format(new Date());
  const cand = (code: string) => ({ code, store: "Paris", benefit: "10%", source: { kind: "telegram", title: "x", date: today, url: "https://t.me/x/1", works: true } });
  const finish = (h: string, codes: string[], sentCodes: string[] = []) =>
    db.execute(sql`update coupon_hunts set web_status = 'done', telegram_status = 'done', candidates = ${JSON.stringify(codes.map(cand))}::jsonb, sent_codes = array(select jsonb_array_elements_text(${JSON.stringify(sentCodes)}::jsonb)) where id = ${h}`);
  const h1 = await createHunt(db, userId, "Paris", undefined, { notify: true });
  calls = [];
  check("Sin terminar no avisa", (await notifyFinishedHunts(db, cfg)) === 0);
  await finish(h1, ["VISTO10", "NUEVO20"], ["VISTO10"]);
  calls = [];
  await notifyFinishedHunts(db, cfg);
  check("Al terminar avisa solo lo nuevo", texts().length === 1 && texts()[0]!.includes("NUEVO20") && !texts()[0]!.includes("VISTO10"), texts());
  check("No lo repite", (await notifyFinishedHunts(db, cfg)) === 0);
  check("Búsqueda diaria: una por día", (await queueDailyHunts(db, noon)) >= 1 && (await queueDailyHunts(db, noon)) === 0);
  const [auto] = (await db.execute(sql`select id, store from coupon_hunts where user_id = ${userId} and auto`)) as unknown as { id: string; store: string }[];
  check("   en una tienda que sigue", auto?.store === "Paris", auto);
  await finish(auto!.id, ["NUEVO20"]);
  check("   sin novedades no escribe", (await notifyFinishedHunts(db, cfg)) === 0);
  await say("/diario");
  await db.execute(sql`delete from coupon_hunts where user_id = ${userId} and auto`);
  await db.execute(sql`delete from rate_limits where key = ${`auto-hunt:${userId}`}`);
  check("   /diario la apaga", (await queueDailyHunts(db, noon)) === 0);

  // Webhook
  await processTelegramUpdates(db, cfg);
  check("Registra el webhook si la web responde", hook.url === "https://app.test/api/telegram");
  calls = [];
  await processTelegramUpdates(db, cfg);
  check("Con webhook activo no usa getUpdates", !calls.some((c) => c.method === "getUpdates"));
  calls = [];
  await processTelegramUpdates(db, { token, appUrl: "http://localhost:3000" });
  check("La app en el PC no lo toca", !!hook.url && !calls.some((c) => /setWebhook|deleteWebhook/.test(c.method)));
  hook = { ...hook, pending_update_count: 3, last_error_date: Math.floor(Date.now() / 1000) };
  await processTelegramUpdates(db, cfg);
  check("Si falla, vuelve a leer desde el worker", hook.url === "" && calls.some((c) => c.method === "getUpdates"));
  webOk = false;
  await processTelegramUpdates(db, cfg);
  check("No lo registra si la web no lo atiende", hook.url === "");

  const same: TgUpdate = { update_id: ++upd, message: { message_id: 1, chat: { id: chat, type: "private" }, text: "/ayuda" } };
  calls = [];
  await handleUpdate(db, cfg, same);
  await handleUpdate(db, cfg, same);
  check("Un mensaje repetido se atiende una vez", texts().length === 1);
  // Stock: agotada no llega; con stock y más cara lo dice; sin confirmar llega con la nota.
  {
    const { checkDealStock, stockLine } = await import("./stock-check");
    const post = (url: string) => ({ text: "Producto $10.000", previewTitle: null, links: [url], storeLinks: [{ url, storeName: "x" }] });
    const page = (status: number, body = "") => (async (u: string) => (u.endsWith("robots.txt") ? new Response("", { status: 404 }) : new Response(body, { status }))) as never;
    check("Sin link: no afirma nada", (await checkDealStock(db, { text: "Hola", previewTitle: null, links: [], storeLinks: [] })).state === "unknown");
    const st = await checkDealStock(db, post("https://www.falabella.com/falabella-cl/product/123456/x"), page(403));
    check("Falabella nunca se abre directo", st.state === "unknown" && st.host === "falabella.com");
    const [o] = (await db.execute(sql`select id, channel_id, external_id, text, links, store_links, fingerprint from deal_posts where channel_id = ${`g:${group}`} order by id desc limit 1`)) as unknown as { channel_id: string; external_id: number; text: string; fingerprint: string | null }[];
    const own = { channelId: o!.channel_id, externalId: Number(o!.external_id), fingerprint: o!.fingerprint, text: o!.text, previewTitle: null, links: [], storeLinks: [] };
    check("Sin respuestas: no se marca agotada", (await checkDealStock(db, own)).state === "unknown");
    const [r] = (await db.execute(sql`insert into deal_posts (channel_id, external_id, posted_at, text, reply_to) values (${o!.channel_id}, 999001, now(), 'agotado', ${o!.external_id}) returning id`)) as unknown as { id: number }[];
    check("Responden «agotado»: agotada", (await checkDealStock(db, own)).state === "out");
    await db.execute(sql`delete from deal_posts where id = ${r!.id}`);
    check("Aviso con stock y precio distinto", stockLine({ state: "in", price: 15_000 }, 10_000, false).includes("15.000"));
    check("Sin confirmar dice la antigüedad", stockLine({ state: "unknown" }, 1, false, new Date(Date.now() - 12 * 60_000)).endsWith("hace 12 min"));
    check("Con cupón no compara precio", !stockLine({ state: "in", price: 15_000 }, 10_000, true).includes("Ojo"));
    for (const [state, llega] of [["out", 0], ["in", 1], ["unknown", 1]] as const) {
      const [p] = (await db.execute(sql`select id from deal_posts where channel_id = ${`g:${group}`} order by id desc limit 1`)) as unknown as { id: number }[];
      await db.execute(sql`delete from deal_matches where user_id = ${userId}`);
      await db.execute(sql`insert into deal_matches (user_id, post_id, reasons, hot) values (${userId}, ${p!.id}, ${sql`array['Prueba']`}, true)`);
      calls = [];
      await notifyDealMatches(db, cfg.appUrl, httpTransport({ appUrl: cfg.appUrl, telegramToken: token }), { checkStock: async () => ({ state }), cheaperElsewhere: async () => undefined });
      check(`Stock ${state}: ${llega ? "llega" : "no llega"}`, texts().length === llega, texts());
    }
  }
  await say("/stop");
  check("/stop desvincula", (await say("/lista")).includes("vincula tu cuenta"));
} finally {
  await db.execute(sql`delete from coupon_hunts where user_id = ${userId}`);
  await db.execute(sql`delete from deal_channels where chat_id = ${group}`);
  await db.execute(sql`delete from products p where exists (select 1 from watches w where w.product_id = p.id and w.user_id = ${userId})`);
  await db.execute(sql`delete from profiles where id = ${userId}`);
  await db.execute(sql`delete from auth.users where id = ${userId}`);
  await db.$client.end();
}
console.log(ok ? "\n✅ Bot OK" : "\n❌ Falló");
process.exitCode = ok ? 0 : 1;
