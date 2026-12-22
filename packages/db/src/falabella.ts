import { falabellaSearch, parseListingUrl, type AdapterContext, type SearchResult } from "@rastreador/core";
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import type { Database } from "./client";
import * as schema from "./schema";
import { recordCapture } from "./track";

/*
 * Falabella no deja leer sus fichas desde el servidor, pero su buscador sí responde (y su robots.txt lo permite).
 * Los productos que no están en SoloTodo (ropa, hogar…) se actualizan buscando su nombre y tomando SOLO el resultado
 * con el mismo link. Si no aparece, no se toca nada: no se adivina.
 */

const productId = (url: string) => {
  const p = parseListingUrl(url);
  return (p.ok ? p.url : url).match(/\/product\/([^/?#]+)/)?.[1];
};

export function sameFalabella(results: SearchResult[], url: string): SearchResult | undefined {
  const id = productId(url);
  return id ? results.find((r) => productId(r.url) === id) : undefined;
}

/** Busca la ficha por marca + nombre (lo más preciso) y, si no aparece, solo por nombre. */
export async function findInFalabella(ctx: AdapterContext, p: { url: string; title: string; brand?: string | null }): Promise<SearchResult | undefined> {
  const title = p.title.replace(/^Pendiente:\s*/, "").slice(0, 80);
  if (title.length < 4) return undefined;
  const named = p.brand && !title.toLowerCase().includes(p.brand.toLowerCase()) ? `${p.brand} ${title}` : title;
  for (const q of new Set([named, title])) {
    const hit = sameFalabella(await falabellaSearch.search(q, ctx), p.url);
    if (hit) return hit;
  }
  return undefined;
}

export async function falabellaPass(
  db: Database,
  ctx: AdapterContext,
  opts: { limit?: number; gapMs?: number } = {},
): Promise<{ refreshed: number; changed: number; missing: number; errors: number }> {
  const sum = { refreshed: 0, changed: 0, missing: 0, errors: 0 };
  const store = await db.query.stores.findFirst({ where: eq(schema.stores.id, "falabella") });
  if (!store?.enabled || store.paused) return sum;
  const l = schema.listings;
  const rows = await db
    .select({ id: l.id, url: l.url, title: l.title, brand: schema.products.brand })
    .from(l)
    .innerJoin(schema.products, eq(schema.products.id, l.productId))
    .where(
      and(
        eq(l.storeId, "falabella"),
        eq(l.status, "active"),
        isNull(l.solotodoEntityId),
        or(isNull(l.lastCheckedAt), lt(l.lastCheckedAt, new Date(Date.now() - 6 * 3_600_000))),
        sql`exists (select 1 from watch_listings wl join watches w on w.id = wl.watch_id where wl.listing_id = ${l.id} and wl.enabled and w.active)`,
      ),
    )
    .orderBy(sql`${l.lastCheckedAt} asc nulls first`)
    .limit(opts.limit ?? 20);
  for (const [i, r] of rows.entries()) {
    if (i) await new Promise((f) => setTimeout(f, opts.gapMs ?? 4_000));
    try {
      const hit = await findInFalabella(ctx, r);
      if (!hit) {
        sum.missing++;
        continue;
      }
      const { changed } = await recordCapture(db, r.id, hit, "feed", null);
      sum.refreshed++;
      if (changed) sum.changed++;
    } catch {
      // Bloqueo o caída: no se insiste en esta pasada.
      sum.errors++;
      break;
    }
  }
  return sum;
}
