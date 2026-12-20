import {
  chileToday,
  listModels,
  llmProviders,
  mergeHunt,
  mergePromos,
  type HuntItem,
} from "@rastreador/core";
import { createDb, schema } from "@rastreador/db";
import { createHunt, huntProviders, runWebHunt } from "@rastreador/db/coupon-hunt";
import { eq } from "drizzle-orm";
import { env } from "./env";

/*
 * Diagnóstico del buscador de cupones (`pnpm --filter @rastreador/worker coupon:probe "Paris"`): corre cada frente
 * con las IAs reales y muestra qué respondió cada una. No escribe en la base. Nunca imprime claves: solo el
 * nombre y modelo de la IA, el error que dio, cuántas páginas leyó y el comienzo de su respuesta.
 */
const store = process.argv[2] ?? "Paris";
const db = createDb(env.databaseUrl, { max: 1 });
try {
  const providers = await huntProviders(db);
  console.log(
    `IAs que buscan en internet: ${providers.map((p) => `${p.name} (${p.model})`).join(", ") || "NINGUNA"}`,
  );
  // Modelos disponibles en cada cuenta (para ver cuál busca en internet) y si la clave responde sin búsqueda.
  for (const p of providers) {
    const models = await listModels(p).catch(() => [] as string[]);
    console.log(
      `Modelos de ${p.name}: ${models.filter((m) => /compound|search|flash|pro|gpt-oss|llama-4|kimi/i.test(m)).join(", ") || "(no se pudo listar)"}`,
    );
  }
  for (const p of llmProviders()) {
    if (p.kind !== "gemini") continue;
    for (const model of [p.model, "gemini-3.5-flash-lite", "gemini-3.5-flash"]) {
      for (const search of [false, true]) {
        const r = await fetch(`${p.url}/${model}:generateContent`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": p.key! },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: "Responde solo: ok" }] }],
            ...(search && { tools: [{ google_search: {} }] }),
          }),
        });
        const body = (await r.text()).replaceAll(p.key!, "***").replace(/\s+/g, " ");
        console.log(
          `Gemini ${model} ${search ? "CON" : "sin"} búsqueda: ${r.status} ${r.ok ? "" : body.slice(0, 300)}`,
        );
      }
    }
  }
  // Groq: búsqueda web integrada de los modelos gpt-oss ("browser_search").
  for (const p of providers.filter((x) => x.id === "groq")) {
    for (const model of ["openai/gpt-oss-20b", "openai/gpt-oss-120b"]) {
      const r = await fetch(p.url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${p.key}` },
        body: JSON.stringify({
          model,
          messages: [
            {
              role: "user",
              content:
                "Busca en internet un cupón de descuento vigente para la tienda Paris Chile y dime el código y la fuente.",
            },
          ],
          tools: [{ type: "browser_search" }],
          max_tokens: 2048,
        }),
      });
      const body = (await r.text()).replaceAll(p.key!, "***").replace(/\s+/g, " ");
      console.log(`Groq ${model} browser_search: ${r.status} ${body.slice(0, 1500)}`);
    }
  }
  if (process.env.ONLY_MODELS) process.exit(0);
  // El camino real del buscador (Tavily + IA, o IA que busca sola), con una búsqueda de prueba que se borra al final.
  const id = await createHunt(db, "00000000-0000-4000-8000-00000000c0de", store);
  try {
    await runWebHunt(db, id, { ifNoAi: "skip", budgetMs: 280_000 });
    const hunt = await db.query.couponHunts.findFirst({ where: eq(schema.couponHunts.id, id) });
    console.log("\nRegistro:");
    for (const l of (hunt?.log ?? []) as { text: string }[]) console.log(`  ${l.text}`);
    const items = (hunt?.candidates ?? []) as HuntItem[];
    console.log("\nCódigos:");
    for (const c of mergeHunt(items, chileToday()))
      console.log(
        `  ${c.code} · ${c.store ?? "?"} · ${c.status}/${c.confidence} · ${c.sources.map((x) => x.url ?? x.title).join(" ")}`,
      );
    console.log("Campañas:");
    for (const p of mergePromos(items, chileToday()))
      console.log(
        `  ${p.bank} · ${p.benefit} · ${p.status} · ${p.sources.map((x) => x.url ?? x.title).join(" ")}`,
      );
  } finally {
    await db.delete(schema.couponHunts).where(eq(schema.couponHunts.id, id));
  }
} finally {
  await db.$client.end();
}
