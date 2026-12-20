import {
  HUNT_ANGLES,
  askWebSearch,
  chileToday,
  extractJson,
  huntPrompt,
  huntTarget,
  listModels,
  llmProviders,
  parseHuntAnswer,
  parsePromoAnswer,
} from "@rastreador/core";
import { createDb } from "@rastreador/db";
import { huntProviders } from "@rastreador/db/coupon-hunt";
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
  console.log(`IAs que buscan en internet: ${providers.map((p) => `${p.name} (${p.model})`).join(", ") || "NINGUNA"}`);
  // Modelos disponibles en cada cuenta (para ver cuál busca en internet) y si la clave responde sin búsqueda.
  for (const p of providers) {
    const models = await listModels(p).catch(() => [] as string[]);
    console.log(`Modelos de ${p.name}: ${models.filter((m) => /compound|search|flash|pro|gpt-oss|llama-4|kimi/i.test(m)).join(", ") || "(no se pudo listar)"}`);
  }
  for (const p of llmProviders()) {
    if (p.kind !== "gemini") continue;
    for (const model of [p.model, "gemini-3.5-flash-lite", "gemini-3.5-flash"]) {
      for (const search of [false, true]) {
        const r = await fetch(`${p.url}/${model}:generateContent`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": p.key! },
          body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "Responde solo: ok" }] }], ...(search && { tools: [{ google_search: {} }] }) }),
        });
        const body = (await r.text()).replaceAll(p.key!, "***").replace(/\s+/g, " ");
        console.log(`Gemini ${model} ${search ? "CON" : "sin"} búsqueda: ${r.status} ${r.ok ? "" : body.slice(0, 300)}`);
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
          messages: [{ role: "user", content: "Busca en internet un cupón de descuento vigente para la tienda Paris Chile y dime el código y la fuente." }],
          tools: [{ type: "browser_search" }],
          max_tokens: 2048,
        }),
      });
      const body = (await r.text()).replaceAll(p.key!, "***").replace(/\s+/g, " ");
      console.log(`Groq ${model} browser_search: ${r.status} ${body.slice(0, 1500)}`);
    }
  }
  if (process.env.ONLY_MODELS) process.exit(0);
  const today = chileToday();
  for (const [i, angle] of HUNT_ANGLES.entries()) {
    const errors: string[] = [];
    const answer = await askWebSearch(huntPrompt(angle, huntTarget(store), today), {
      providers,
      start: i,
      timeoutMs: 60_000,
      onError: (_p, m) => errors.push(m),
    });
    console.log(`\n== ${angle.label}`);
    for (const e of errors) console.log(`  error: ${e}`);
    if (!answer) {
      console.log("  ninguna IA respondió");
      continue;
    }
    console.log(`  ${answer.provider.name} (${answer.provider.model}) · ${answer.sources.length} páginas · ${answer.text.length} caracteres`);
    console.log(`  respuesta: ${answer.text.replace(/\s+/g, " ").slice(0, 700)}`);
    try {
      const json = extractJson(answer.text);
      const raw = (json as { cupones?: unknown[] }).cupones?.length ?? 0;
      const rawP = (json as { campanas?: unknown[] }).campanas?.length ?? 0;
      const codes = parseHuntAnswer(json, angle.kind, today, { pages: answer.sources, defaultStore: store });
      const promos = angle.promos ? parsePromoAnswer(json, angle.kind, today, { defaultStore: store }) : [];
      console.log(`  JSON ok: ${raw} cupones (${codes.length} válidos), ${rawP} campañas (${promos.length} válidas)`);
    } catch (e) {
      console.log(`  JSON inválido: ${(e as Error).message}`);
    }
  }
} finally {
  await db.$client.end();
}
