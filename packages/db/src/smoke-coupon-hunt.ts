import { chileToday, mergeHunt, mergePromos, type HuntCandidate, type HuntItem, type LlmProvider } from "@rastreador/core";
import { config } from "dotenv";
import { fileURLToPath } from "node:url";
import { createDb } from "./client";
import { saveBins } from "./radar";
import { claimTelegramHunts, createHunt, finishTelegramHunt, getHunt, huntsNeedingWeb, runWebHunt } from "./coupon-hunt";
import * as schema from "./schema";

/*
 * Prueba del buscador de cupones contra una base de pruebas, con IAs simuladas (no gasta búsquedas reales).
 *   DATABASE_URL=postgres://...base-de-pruebas pnpm --filter @rastreador/db exec tsx src/smoke-coupon-hunt.ts
 */
config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)) });
const db = createDb(process.env.DATABASE_URL, { max: 2 });
const today = chileToday();
const userId = "00000000-0000-4000-8000-000000000001";

// Gemini simulado: cada frente devuelve un código; uno inventado (no está en la cita) y uno de otra tienda.
const gemini: LlmProvider = { id: "gemini", name: "Gemini", kind: "gemini", url: "https://example.test/models", key: "k", model: "m" };
// Las páginas de los bancos no se leen aquí: tienen sus propias pruebas en core.
const noBanks = async () => ({ items: [], log: [] });
let calls = 0;
const fakeFetch = (async (_url: string, init: RequestInit) => {
  calls++;
  const prompt = String(JSON.parse(String(init.body)).contents[0].parts[0].text);
  const verify = prompt.includes("siguen vigentes HOY");
  const cupones = verify
    ? [{ codigo: "PARIS15", tienda: "Paris", cita: "PARIS15 me funcionó ayer", publicado: today, url: "https://www.reddit.com/r/chile/1", funciona: true }]
    : [
        { codigo: "PARIS15", tienda: "Paris", beneficio: "15% off", cita: "Usa PARIS15 en paris.cl", publicado: today, url: "https://www.paris.cl/bases", funciona: null },
        { codigo: "INVENTADO1", tienda: "Paris", cita: "descuentos en paris", publicado: today },
        { codigo: "RIPLEY10", tienda: "Ripley", cita: "RIPLEY10 en ripley", publicado: today },
      ];
  const campanas = prompt.includes('"campanas"')
    ? [{ banco: "Santander", tienda: "Paris", beneficio: "20% de descuento", cita: "20% pagando con tarjetas Santander en Paris", vence: "2099-12-31", publicado: today, url: "https://banco.santander.cl/beneficios" }]
    : [];
  return new Response(
    JSON.stringify({
      candidates: [{ content: { parts: [{ text: "```json\n" + JSON.stringify({ cupones, campanas }) + "\n```" }] }, groundingMetadata: { groundingChunks: [{ web: { uri: "https://x.test/a", title: "x.test" } }] } }],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}) as unknown as typeof fetch;

try {
  // Mensaje del Radar con un cupón de Paris.
  const [ch] = await db.insert(schema.dealChannels).values({ id: "c:smoke_cupones", kind: "channel", handle: "smoke_cupones", title: "Canal de prueba" }).onConflictDoNothing().returning();
  await db.insert(schema.dealPosts).values({ channelId: ch?.id ?? "c:smoke_cupones", externalId: 77, postedAt: new Date(), text: "Paris: cupón PARISVIP20 para 20% en zapatillas" }).onConflictDoNothing();
  const [binPost] = await db
    .insert(schema.dealPosts)
    .values({ channelId: ch?.id ?? "c:smoke_cupones", externalId: 79, postedAt: new Date(), text: "Paris: 30% dcto con tarjetas Santander que empiecen con 4567 89\nNo aplica: 4567 8912 3456 7890" })
    .onConflictDoNothing()
    .returning();
  if (binPost) await saveBins(db, binPost.id, binPost.channelId, binPost.text, []);
  const stored = await db.select().from(schema.dealBins);
  console.log("BIN guardados:", stored.map((b) => `${b.bin} ${b.bank} ${b.stores}`));
  if (stored.some((b) => b.bin.length !== 6)) throw new Error("se guardó algo que no es un BIN de 6 dígitos");
  await db.insert(schema.dealPosts).values({ channelId: ch?.id ?? "c:smoke_cupones", externalId: 78, postedAt: new Date(), text: "Paris: 25% dcto pagando con tarjeta CMR este finde" }).onConflictDoNothing();

  const id = await createHunt(db, userId, "Paris");
  await runWebHunt(db, id, { ifNoAi: "wait", budgetMs: 60_000, providers: [gemini], engines: [], fetchImpl: fakeFetch, bankBenefits: noBanks });
  const hunt = await getHunt(db, userId, id);
  const merged = mergeHunt(hunt!.candidates as HuntCandidate[], today);
  console.log("llamadas a la IA:", calls, "· estado internet:", hunt!.webStatus);
  console.log("registro:", (hunt!.log as { text: string }[]).map((l) => l.text));
  console.log(
    "cupones:",
    merged.map((c) => `${c.code} ${c.status}/${c.confidence} fuentes=${c.sources.length}`),
  );
  const promos = mergePromos(hunt!.candidates as HuntItem[], today);
  console.log("campañas:", promos.map((p) => `${p.bank} ${p.benefit} ${p.status}/${p.confidence} fuentes=${p.sources.length}`));
  if (!promos.some((p) => p.bank === "Santander" && p.status === "vigente")) throw new Error("falta la campaña de Santander");
  if (!promos.some((p) => p.bank === "Banco Falabella / CMR")) throw new Error("falta la campaña del Radar");
  if (!promos.some((p) => p.bank === "Santander" && p.bins.includes("456789"))) throw new Error("falta el BIN en la campaña de Santander");
  const codes = merged.map((c) => c.code);
  if (codes.includes("INVENTADO1") || codes.includes("RIPLEY10")) throw new Error("entró un código inventado o de otra tienda");
  if (!codes.includes("PARIS15") || !codes.includes("PARISVIP20")) throw new Error("faltan códigos");
  if (merged.find((c) => c.code === "PARIS15")!.confidence !== "alta") throw new Error("PARIS15 debería tener confianza alta");

  // Tavily + IA que extrae: solo entra el código que está en la página (INVENTADO2 no aparece en ninguna).
  const tavily: LlmProvider = { id: "tavily", name: "Tavily", kind: "tavily", url: "https://tavily.test/search", key: "t", model: "basic" };
  let tavilyCalls = 0;
  const fetchT = (async (url: string, init: RequestInit) => {
    if (url.startsWith("https://tavily.test")) {
      tavilyCalls++;
      return new Response(
        JSON.stringify({ results: [{ url: "https://www.reddit.com/r/chile/2", title: "Cupones Paris", content: "Me funcionó PARISNAV25 ayer en paris.cl", published_date: "2026-12-18T10:00:00Z" }] }),
        { status: 200 },
      );
    }
    const prompt = String(JSON.parse(String(init.body)).contents[0].parts[0].text);
    const campanas = prompt.includes('"campanas"') ? [] : undefined;
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    cupones: [
                      { codigo: "PARISNAV25", tienda: "Paris", cita: "Me funcionó PARISNAV25 ayer", url: "https://www.reddit.com/r/chile/2", funciona: true },
                      { codigo: "INVENTADO2", tienda: "Paris", cita: "usa INVENTADO2", url: "https://www.reddit.com/r/chile/2" },
                    ],
                    campanas,
                  }),
                },
              ],
            },
          },
        ],
      }),
      { status: 200 },
    );
  }) as unknown as typeof fetch;
  const idT = await createHunt(db, userId, "Paris");
  await runWebHunt(db, idT, { ifNoAi: "skip", budgetMs: 60_000, providers: [], engines: [tavily], extractors: [gemini], fetchImpl: fetchT, bankBenefits: noBanks });
  const ht = await getHunt(db, userId, idT);
  const mt = mergeHunt(ht!.candidates as HuntCandidate[], today);
  console.log("Tavily:", tavilyCalls, "búsquedas ·", (ht!.log as { text: string }[]).map((l) => l.text).filter((t) => t.includes("Tavily")).slice(0, 2));
  console.log("Tavily cupones:", mt.map((c) => `${c.code} ${c.status} ${c.sources.map((x) => x.date).join(",")}`));
  if (!mt.some((c) => c.code === "PARISNAV25" && c.sources.some((x) => x.date === "2026-12-18"))) throw new Error("falta PARISNAV25 con la fecha de la página");
  if (mt.some((c) => c.code === "INVENTADO2")) throw new Error("entró un código que no está en la página");
  await db.delete(schema.couponHunts).where(sqlIn([idT]));

  // Sin IA en la web: queda para el radar.
  const id2 = await createHunt(db, userId, "Ripley");
  await runWebHunt(db, id2, { ifNoAi: "wait", budgetMs: 10_000, providers: [], engines: [], bankBenefits: noBanks });
  if (!(await huntsNeedingWeb(db)).includes(id2)) throw new Error("la búsqueda sin IA debería quedar para el radar");

  // Parte de Telegram.
  const claimed = await claimTelegramHunts(db);
  if (!claimed.some((c) => c.id === id)) throw new Error("no se tomó la búsqueda de Telegram");
  if ((await claimTelegramHunts(db)).some((c) => c.id === id)) throw new Error("se tomó dos veces");
  await finishTelegramHunt(db, id, "Paris", [
    { chatTitle: "Grupo ofertas", messageId: 5, date: new Date(), text: "cupón PARIS15 para Paris", replies: ["me funcionó PARIS15 recién"] },
  ]);
  const after = mergeHunt((await getHunt(db, userId, id))!.candidates as HuntCandidate[], today).find((c) => c.code === "PARIS15")!;
  console.log("tras Telegram:", after.sources.map((s) => `${s.kind}:${s.title}:${s.works}`));
  if (!after.sources.some((s) => s.kind === "telegram" && s.works === true)) throw new Error("falta la confirmación de Telegram");

  await db.delete(schema.couponHunts).where(sqlIn([id, id2]));
  console.log("OK");
} finally {
  await db.$client.end();
}

function sqlIn(ids: string[]) {
  return inArray(schema.couponHunts.id, ids);
}
import { inArray } from "drizzle-orm";
