import {
  createSiteAdapter,
  isAllowed,
  normalizeListingUrl,
  parseQuery,
  parseRobots,
  platformOf,
  siteName,
  siteSearch,
  siteSearchTemplate,
  siteStoreId,
  type ProductSnapshot,
} from "@rastreador/core";
import { eq } from "drizzle-orm";
import type { Database } from "./client";
import * as schema from "./schema";
import { resolvesPublic } from "./telegram";
import { ensureTracked, recordCapture, takeRateLimit } from "./track";

/*
 * "Agregar este sitio": seguir un producto de una tienda que la app no conoce, sin tocar código.
 * Seguridad (el servidor hace requests a un link que pega el usuario):
 * - solo https, puerto 443, dominios públicos (nunca IPs, localhost ni redes internas; se revisa cada redirección);
 * - respeta robots.txt; máx. 3 MB, 10 s; User-Agent honesto; máx. 5 sitios nuevos por hora por usuario.
 */

const UA = process.env.WORKER_USER_AGENT ?? "RastreadorPreciosPersonal/0.1 (uso personal; seguimiento de precios)";
const MAX_BYTES = 3_000_000;

async function assertPublicHttps(url: URL): Promise<void> {
  if (url.protocol !== "https:") throw new Error("Solo links https.");
  if (url.port && url.port !== "443") throw new Error("Ese link usa un puerto raro.");
  if (/^(localhost|[\d.]+|\[.*\])$/i.test(url.hostname) || !url.hostname.includes(".")) throw new Error("Ese link no es de una tienda pública.");
  if (!(await resolvesPublic(url.hostname))) throw new Error("No encontramos ese sitio (o apunta a una red interna).");
}

/** GET seguro: valida el destino y cada redirección (máx. 3), con límite de tiempo y tamaño. */
export async function safeFetch(input: string, init: RequestInit = {}): Promise<Response> {
  let url = new URL(input);
  for (let hop = 0; hop < 4; hop++) {
    await assertPublicHttps(url);
    const res = await fetch(url, {
      ...init,
      method: "GET",
      redirect: "manual",
      headers: { "user-agent": UA, accept: "text/html,application/json;q=0.9,*/*;q=0.8", "accept-language": "es-CL,es;q=0.9", ...init.headers },
      signal: AbortSignal.timeout(10_000),
    });
    const loc = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && loc) {
      url = new URL(loc, url);
      continue;
    }
    // Corta respuestas enormes (no se lee más de 3 MB).
    const reader = res.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES) {
        await reader.cancel();
        throw new Error("La página es demasiado grande.");
      }
      chunks.push(value);
    }
    return new Response(Buffer.concat(chunks), { status: res.status, headers: res.headers });
  }
  throw new Error("Demasiadas redirecciones.");
}

export async function robotsAllow(url: URL): Promise<boolean> {
  try {
    const res = await safeFetch(`${url.origin}/robots.txt`);
    if (!res.ok) return true; // sin robots.txt: se permite
    return isAllowed(parseRobots(await res.text(), UA), url.pathname + url.search);
  } catch {
    return true;
  }
}

/**
 * ¿Se puede buscar en esta tienda sin abrirla? Prueba una vez el buscador público de su plataforma con el nombre del
 * producto recién leído: solo se acepta si robots.txt lo permite y devuelve productos. Entrega la dirección para guardarla.
 */
async function findSiteSearch(probe: Extract<SiteProbe, { ok: true }>): Promise<string | undefined> {
  if (!probe.platform) return undefined;
  const template = siteSearchTemplate(probe.platform, new URL(probe.snapshot.url).origin);
  const source = siteSearch({ id: siteStoreId(probe.host), name: probe.name, domain: probe.host, template });
  const query = parseQuery(probe.snapshot.title).tokens.slice(0, 2).join(" ");
  if (!source || !query) return undefined;
  try {
    if (!(await robotsAllow(new URL(source.searchUrl(query))))) return undefined;
    return (await source.search(query, { fetch: safeFetch })).length ? template : undefined;
  } catch {
    return undefined; // Sin buscador legible: la tienda se sigue igual y queda el link para buscar a mano.
  }
}

export type SiteProbe = { ok: true; snapshot: ProductSnapshot; name: string; host: string; platform?: ReturnType<typeof platformOf> } | { ok: false; error: string; kind?: "blocked" | "not_found" | "robots" };

/** Prueba un link de una tienda desconocida: ¿permite leerlo y publica nombre y precio? (1 o 2 requests). */
export async function probeSite(rawUrl: string): Promise<SiteProbe> {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
    await assertPublicHttps(url);
  } catch (err) {
    return { ok: false, error: (err as Error).message.startsWith("Invalid") ? "Eso no parece un link válido." : (err as Error).message };
  }
  if (!(await robotsAllow(url))) return { ok: false, kind: "robots", error: "Ese sitio no permite que programas lean sus páginas (robots.txt). Puedes ingresar el precio a mano." };
  const host = url.hostname.replace(/^www\./, "");
  const storeId = siteStoreId(host);
  try {
    const page = await safeFetch(url.toString());
    const html = await page.clone().text();
    const adapter = createSiteAdapter(storeId);
    const snapshot = await adapter.getProduct(url.toString(), {
      fetch: async (u) => (u === url.toString() ? page : (await robotsAllow(new URL(u))) ? safeFetch(u) : new Response("", { status: 403 })),
    });
    return { ok: true, snapshot, name: siteName(html, url.hostname), host, platform: platformOf(html) };
  } catch (err) {
    const kind = (err as { kind?: string }).kind;
    return {
      ok: false,
      ...((kind === "blocked" || kind === "not_found") && { kind }),
      error:
        kind === "blocked"
          ? "Ese sitio bloquea a los programas que leen precios. Puedes ingresar el precio a mano."
          : kind === "not_found"
            ? "Esa página no existe (404). Revisa el link."
            : "No encontramos el precio en esa página: el sitio no lo publica en un formato estándar (suele pasar en sitios que cargan el precio después). Puedes seguirlo ingresando el precio a mano.",
    };
  }
}

/** Crea la tienda (si no existe), sigue el producto y guarda el primer precio. */
export async function addSiteAndTrack(
  db: Database,
  userId: string,
  rawUrl: string,
  /** Sumarla a un producto que ya se sigue. */
  toProduct?: string,
): Promise<{ ok: true; productId: string; storeName: string } | { ok: false; error: string }> {
  if (!(await takeRateLimit(db, `add-site:${userId}`, 5, 3600))) return { ok: false, error: "Llegaste al máximo de 5 sitios nuevos por hora." };
  const probe = await probeSite(rawUrl);
  if (!probe.ok) return probe;

  const storeId = siteStoreId(probe.host);
  const existing = await db.query.stores.findFirst({ where: eq(schema.stores.id, storeId) });
  if (!existing) {
    const search = await findSiteSearch(probe);
    await db
      .insert(schema.stores)
      .values({
        id: storeId,
        name: probe.name,
        domain: probe.host,
        sourceChain: ["server", "manual"],
        searchMode: search ? "server" : "link",
        searchUrlTemplate: search ?? `https://${probe.host}/search?q={query}`,
        minCheckIntervalMin: 360,
        maxRequestsPerMin: 4,
        enabled: true,
        notes: "Agregada desde la web (lector genérico: JSON-LD, metadatos o Shopify).",
      })
      .onConflictDoNothing();
    await db.insert(schema.storeRate).values({ storeId }).onConflictDoNothing();
  } else if (!existing.enabled) {
    return { ok: false, error: `${existing.name} está desactivada.` };
  }
  const storeName = existing?.name ?? probe.name;
  const url = normalizeListingUrl(probe.snapshot.url);
  const { productId, listingId } = await ensureTracked(db, userId, { url, storeId, storeName }, {
    title: probe.snapshot.title,
    brand: probe.snapshot.brand,
    imageUrl: probe.snapshot.imageUrl,
    ean: probe.snapshot.ean,
  }, toProduct);
  await recordCapture(db, listingId, { ...probe.snapshot, url }, "server", userId);
  return { ok: true, productId, storeName };
}

/** ¿Ya existe una tienda agregada desde la web para este link? (para seguir otros productos del mismo sitio). */
export async function siteStoreFor(db: Database, rawUrl: string) {
  try {
    const host = new URL(rawUrl.trim()).hostname;
    const store = await db.query.stores.findFirst({ where: eq(schema.stores.id, siteStoreId(host)) });
    return store?.enabled ? store : undefined;
  } catch {
    return undefined;
  }
}
