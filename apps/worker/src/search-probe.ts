import {
  adapters,
  falabellaSearch,
  groupResults,
  isAllowed,
  mixStores,
  storeCounts,
  OPEN_SHOPS,
  parseQuery,
  parseRobots,
  solotodoSearch,
  type SearchResult,
  type SearchSource,
} from "@rastreador/core";
import { env } from "./env";

/*
 * Diagnóstico del buscador de productos (`pnpm --filter @rastreador/worker search:probe`): qué devuelve cada fuente
 * al servidor, con búsquedas genéricas (nunca las de los usuarios: los registros son públicos).
 */
const QUERIES = ["audifonos sony", "freidora de aire", "zapatillas nike hombre", "detergente ariel", "perfume mujer", "polera negra", "iphone 15 128gb", "taladro inalambrico"];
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

// La página publicada (Vercel sale a internet por otra red: una tienda puede responder distinto que a GitHub).
const APP = process.env.APP_URL ?? "https://rastreador-precios-chile.vercel.app";
for (const raw of ["freidora de aire", "audifonos sony"]) {
  const t = Date.now();
  const r = await fetch(`${APP}/buscar?q=${encodeURIComponent(raw)}`, { signal: AbortSignal.timeout(40_000) });
  const text = (await r.text()).replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  console.log(`# WEB ${raw}: ${r.status}, ${Date.now() - t} ms · ${text.match(/\d+ productos? en \d+ tiendas?:.{0,160}/)?.[0] ?? "sin resumen"} · avisos: ${text.match(/[^.]{0,60}no respondió/)?.[0] ?? "ninguno"}`);
}
