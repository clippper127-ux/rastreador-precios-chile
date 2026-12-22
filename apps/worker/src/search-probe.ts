import {
  adapters,
  falabellaSearch,
  googleShopping,
  googleStores,
  groupResults,
  isAllowed,
  mixStores,
  storeCounts,
  OPEN_SHOPS,
  parseListingUrl,
  parseQuery,
  parseRobots,
  solotodoSearch,
  type SearchResult,
  type SearchSource,
} from "@rastreador/core";
import { createDb, schema } from "@rastreador/db";
import { shoppingProvider } from "@rastreador/db/ai-keys";
import { sameFalabella } from "@rastreador/db/falabella";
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
for (const raw of ["polera oversize", "iphone 15 128gb"]) {
  const q = parseQuery(raw);
  const main = [...adapters.filter((a) => a.searchMode === "server" && a.search && a.id !== "vans"), falabellaSearch];
  const all = (await Promise.all([...main.map((s) => s.search!(raw, { fetch: get }).catch(() => [])), solotodoSearch(raw, { fetch: get }).catch(() => [])])).flat().filter((r) => r.title);
  const g = mixStores(groupResults(all, q));
  console.log(`# EXACTOS ${raw}: ${g.length} de ${all.length}`);
  for (const x of g.slice(0, 14)) console.log(`#     ${x.items.map((i) => i.storeId).join("+")} | ${x.title.slice(0, 90)}`);
}

// Falabella: al buscar el nombre de una ficha, ¿vuelve la misma ficha? (así se actualizan los precios seguidos).
for (const raw of ["polera oversize hombre", "freidora de aire"]) {
  const found = (await falabellaSearch.search(raw, { fetch: get })).slice(0, 5);
  let same = 0;
  for (const x of found) if (sameFalabella(await falabellaSearch.search(x.title.slice(0, 80), { fetch: get }).catch(() => []), x.url)) same++;
  console.log(`# FALABELLA ${raw}: ${same} de ${found.length} se reencuentran por nombre`);
}

// Google Shopping: ¿hay clave guardada y se leen los precios? Solo estado y totales, nunca la clave ni de quién es.
const db = createDb(env.databaseUrl, { max: 1 });
try {
  const [k] = await db.select().from(schema.aiKeys).where(eq(schema.aiKeys.provider, "serpapi")).limit(1);
  console.log(`# GOOGLE clave=${k ? "sí" : "no"} error=${k?.lastError ?? "ninguno"}`);
  const p = k && (await shoppingProvider(db, k.userId));
  if (p) {
    const list = await googleShopping(p, "audifonos sony wh-ch720n").catch((e: Error) => e.message);
    const token = typeof list === "string" ? undefined : list[0]?.googleToken;
    console.log(`# GOOGLE ${typeof list === "string" ? list : `${list.length} resultados`} ficha=${!!token}`);
    for (const o of token ? await googleStores(p, token) : []) {
      const l = parseListingUrl(o.url);
      console.log(`# GOOGLE tienda: ${o.store} $${o.price} ${new URL(o.url).hostname} seguible=${l.ok ? l.mode : l.reason}`);
      if (l.ok && l.storeId === "falabella") {
        const again = await falabellaSearch.search(o.title || "audifonos sony wh-ch720n", { fetch: get });
        console.log(`# GOOGLE falabella: ${l.url.replace(/[a-z-]{12,}/gi, "…")} vs ${again.slice(0, 3).map((x) => x.url.replace(/[a-z-]{12,}/gi, "…")).join(" ")} mismo=${!!sameFalabella(again, o.url)}`);
      }
    }
  }
} finally {
  await db.$client.end();
}

// La página publicada (Vercel sale a internet por otra red: una tienda puede responder distinto que a GitHub).
const APP = process.env.APP_URL ?? "https://rastreador-precios-chile.vercel.app";
for (const raw of ["polera froens oversize", "iphone 15 128gb"]) {
  const t = Date.now();
  const r = await fetch(`${APP}/buscar?q=${encodeURIComponent(raw)}`, { signal: AbortSignal.timeout(40_000) });
  const text = (await r.text()).replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  console.log(`# WEB ${raw}: ${r.status}, ${Date.now() - t} ms · ${text.match(/\d+ productos? en \d+ tiendas?:.{0,160}/)?.[0] ?? "sin resumen"} · avisos: ${text.match(/[^.]{0,60}no respondió/)?.[0] ?? "ninguno"}`);
}
