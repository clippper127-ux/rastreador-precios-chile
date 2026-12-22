import {
  adapters,
  falabellaSearch,
  googleShopping,
  groupResults,
  isAllowed,
  matchesQuery,
  mixStores,
  storeCounts,
  OPEN_SHOPS,
  parseQuery,
  parseRobots,
  solotodoSearch,
  type SearchResult,
  type SearchSource,
} from "@rastreador/core";
import { createDb, schema } from "@rastreador/db";
import { shoppingProvider } from "@rastreador/db/ai-keys";
import { eq } from "drizzle-orm";
import { env } from "./env";

/*
 * Diagnóstico del buscador de productos (`pnpm --filter @rastreador/worker search:probe`): qué devuelve cada fuente
 * al servidor, con búsquedas genéricas (nunca las de los usuarios: los registros son públicos).
 */
const QUERIES = ["audifonos sony", "polera negra", "taladro inalambrico"];
const get = (u: string, init?: RequestInit) =>
  fetch(u, { ...init, headers: { "user-agent": env.userAgent, "accept-language": "es-CL,es;q=0.9", ...(init?.headers as Record<string, string>) }, signal: AbortSignal.timeout(10_000) });
const robots = new Map<string, Promise<ReturnType<typeof parseRobots>>>();
async function allowed(u: string): Promise<boolean> {
  const url = new URL(u);
  if (!robots.has(url.origin))
    robots.set(url.origin, get(`${url.origin}/robots.txt`).then(async (r) => (r.ok ? parseRobots(await r.text(), env.userAgent) : { allow: [], disallow: [] }), () => ({ allow: [], disallow: [] })));
  return isAllowed(await robots.get(url.origin)!, url.pathname + url.search);
}

const sources: SearchSource[] = [
  ...adapters.filter((a) => a.searchMode === "server" && a.search).map((a) => ({ id: a.id, name: a.name, searchUrl: a.searchUrl, search: a.search!.bind(a) })),
  falabellaSearch,
  ...OPEN_SHOPS,
  { id: "solotodo", name: "SoloTodo", searchUrl: () => "https://publicapi.solotodo.com/", search: (q, ctx) => solotodoSearch(q, ctx) },
];
for (const raw of QUERIES) {
  const q = parseQuery(raw);
  const all: SearchResult[] = [];
  const t = Date.now();
  const parts = await Promise.all(
    sources.map(async (s) => {
      if (!(await allowed(s.searchUrl(raw)))) return `${s.name}=robots`;
      try {
        const r = (await s.search(raw, { fetch: get })).filter((x) => x.title);
        all.push(...r);
        return r.length ? `${s.name}=${r.length}` : "";
      } catch (e) {
        return `${s.name}=ERROR(${(e as Error).message.slice(0, 30)})`;
      }
    }),
  );
  const g = groupResults(all, q);
  const top = new Set(mixStores(g).slice(0, 12).flatMap((x) => x.items.map((i) => i.storeId))).size;
  const loose = groupResults(all, q, { loose: true });
  console.log(`# ${raw}: ${storeCounts(g).length} tiendas (${top} en los primeros 12), ${g.length} exactos, ${loose.length} con parecidos, ${g.filter((x) => x.items.length > 1).length} en varias tiendas, foto ${g.filter((x) => x.imageUrl).length}, ${Date.now() - t} ms · ${parts.filter(Boolean).join(" ")}`);
}

// Títulos que pasan como "exactos" (productos públicos de búsquedas genéricas), para revisar la precisión a ojo.
for (const raw of ["polera froens oversize", "polera froens", "polera oversize", "iphone 15 128gb", "audifonos sony wh-ch720n", "zapatillas nike air force 1 hombre", "playstation 5", "samsung galaxy s24", "taladro bosch 18v", "leche sin lactosa 1 litro", "airpods pro"]) {
  const q = parseQuery(raw);
  const main = [...adapters.filter((a) => a.searchMode === "server" && a.search && a.id !== "vans"), falabellaSearch];
  const all = (await Promise.all([...main.map((s) => s.search!(raw, { fetch: get }).catch(() => [])), solotodoSearch(raw, { fetch: get }).catch(() => [])])).flat().filter((r) => r.title);
  const g = mixStores(groupResults(all, q));
  console.log(`# EXACTOS ${raw}: ${g.length} de ${all.length}`);
  for (const x of g.slice(0, 14)) console.log(`#     ${x.items.map((i) => i.storeId).join("+")} | ${x.title.slice(0, 90)}`);
}

// Google Shopping: ¿hay clave guardada y se leen los precios? Solo estado y totales, nunca la clave ni de quién es.
const db = createDb(env.databaseUrl, { max: 1 });
try {
  const [k] = await db.select().from(schema.aiKeys).where(eq(schema.aiKeys.provider, "serpapi")).limit(1);
  console.log(`# GOOGLE clave=${k ? "sí" : "no"} error=${k?.lastError ?? "ninguno"}`);
  const p = k && (await shoppingProvider(db, k.userId));
  if (p) {
    const r = await googleShopping(p, "polera froens oversize").catch((e: Error) => e.message);
    if (typeof r === "string") console.log(`# GOOGLE ${r}`);
    else for (const x of r.filter((x) => matchesQuery(parseQuery("polera froens oversize"), x.title, x.brand))) console.log(`# GOOGLE exacto: ${x.storeId.slice(7)} | ${x.title.slice(0, 90)}`);
    if (typeof r !== "string") console.log(`# GOOGLE ${r.length} resultados: ${r.slice(0, 15).map((x) => `${x.storeId.slice(7)} $${x.priceOffer ?? x.priceNormal}`).join(" · ")}`);
  }
} finally {
  await db.$client.end();
}

// La página publicada (Vercel sale a internet por otra red: una tienda puede responder distinto que a GitHub).
const APP = process.env.APP_URL ?? "https://rastreador-precios-chile.vercel.app";
for (const raw of ["freidora de aire", "audifonos sony"]) {
  const t = Date.now();
  const r = await fetch(`${APP}/buscar?q=${encodeURIComponent(raw)}`, { signal: AbortSignal.timeout(40_000) });
  const text = (await r.text()).replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  console.log(`# WEB ${raw}: ${r.status}, ${Date.now() - t} ms · ${text.match(/\d+ productos? en \d+ tiendas?:.{0,160}/)?.[0] ?? "sin resumen"} · avisos: ${text.match(/[^.]{0,60}no respondió/)?.[0] ?? "ninguno"}`);
}
