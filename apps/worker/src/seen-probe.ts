import { adapters, falabellaSearch, groupResults, mentionWords, mixStores, parseQuery, seenVerdict, solotodoSearch } from "@rastreador/core";
import { createDb, schema } from "@rastreador/db";
import { channelMentions, seenInChannels } from "@rastreador/db/seen";
import { env } from "./env";

/*
 * Diagnóstico del historial en el buscador (`pnpm --filter @rastreador/worker seen:probe`), con búsquedas genéricas.
 * Los registros son públicos: se muestran nombres de productos de las tiendas y precios, nunca mensajes ni grupos.
 */
const QUERIES = ["freidora de aire", "iphone 15 128gb", "smart tv samsung 55", "audifonos sony", "detergente ariel", "zapatillas adidas hombre", "parlante jbl", "perfume mujer"];
const get = (u: string, init?: RequestInit) =>
  fetch(u, { ...init, headers: { "user-agent": env.userAgent, "accept-language": "es-CL,es;q=0.9", ...(init?.headers as Record<string, string>) }, signal: AbortSignal.timeout(10_000) });
const db = createDb(env.databaseUrl, { max: 2 });
try {
  const channels = (await db.select({ id: schema.dealChannels.id }).from(schema.dealChannels)).map((c) => c.id);
  for (const raw of QUERIES) {
    const q = parseQuery(raw);
    const stores = [...adapters.filter((a) => a.searchMode === "server" && a.search && a.id !== "vans"), falabellaSearch];
    const all = (await Promise.all([...stores.map((s) => s.search!(raw, { fetch: get }).catch(() => [])), solotodoSearch(raw, { fetch: get }).catch(() => [])])).flat().filter((r) => r.title);
    const groups = mixStores(groupResults(all, q)).slice(0, 40);
    const t = performance.now();
    const mentions = await channelMentions(db, channels, mentionWords(q));
    const t2 = performance.now();
    const seen = await seenInChannels(db, mentions, groups.map((g) => ({ key: g.key, brand: g.brand, titles: [g.title, ...g.items.map((i) => i.title)] })));
    console.log(`# ${raw}: ${groups.length} productos, ${mentions.length} menciones (${Math.round(t2 - t)} ms, ${Math.round(JSON.stringify(mentions).length / 1024)} KB), ${Object.keys(seen).length} con historial (${Math.round(performance.now() - t2)} ms)`);
    for (const g of groups.filter((g) => seen[g.key]).slice(0, 5)) {
      const h = seen[g.key]!;
      const now = Math.min(g.bestNoCard ?? Infinity, g.bestWithCard ?? Infinity);
      console.log(`#    ${g.title.slice(0, 70)} | hoy $${now} | mejor $${h.min} (${h.days} días) | ${seenVerdict(now, h)?.tone ?? "se omite"}${h.live ? " | oferta viva" : ""}`);
    }
  }
} finally {
  await db.$client.end();
}
