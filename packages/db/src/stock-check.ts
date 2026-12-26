import {
  saysSoldOut,
  soldOutHeader,
  adapterById,
  bestPriceWithCard,
  dealCard,
  formatCLP,
  isSiteStore,
  parseListingUrl,
  siteStoreId,
  solotodoSearch,
  SOLOTODO_STORES,
  type PriceState,
  type StockStatus,
} from "@rastreador/core";
import { and, eq, gte, sql } from "drizzle-orm";
import type { Database } from "./client";
import { buyLinks } from "./radar";
import * as schema from "./schema";
import { probeSite, safeFetch, robotsAllow } from "./sites";
import { politeSoloTodo } from "./solotodo";

/*
 * ¿Sigue disponible la oferta? Se revisa justo antes de avisar, por la vía que cada tienda permite:
 * 0. Lo que responden en el grupo ("agotado", "ya no hay"): lo único posible con los sitios que piden captcha.
 * 1. Un precio visto hace menos de 1 h (worker o extensión).
 * 2. Tiendas con lector propio y tiendas chicas: su página, respetando robots.txt.
 * 3. Tiendas que bloquean programas (Falabella, Paris, Ripley, Lider...): la API pública de SoloTodo.
 * Nunca se intenta pasar un captcha: si la tienda no deja, el aviso dice "sin confirmar" y no se le vuelve a
 * preguntar por 12 h.
 */

/** Marca en deal_posts.flags: la oferta estaba agotada al revisarla. */
export const SOLD_OUT = "agotada";
/** La fuente la dio por terminada (Odum la movió a "vencidos"). Va siempre junto a SOLD_OUT, que es la que se filtra. */
export const ENDED = "terminada";
const BLOCKED_MS = 12 * 3_600_000;

export interface DealStock {
  state: "in" | "out" | "unknown";
  /** Precio más bajo que muestra la tienda ahora (con tarjeta, si hay). */
  price?: number;
  /** Host revisado, si el mensaje traía link de compra. */
  host?: string;
  via?: "grupo" | "tienda" | "solotodo" | "reciente";
}

const toState = (s: StockStatus): DealStock["state"] => (s === "in_stock" || s === "preorder" ? "in" : s === "unknown" ? "unknown" : "out");
const fromPrices = (p: PriceState, via: DealStock["via"]): DealStock => ({ state: toState(p.stockStatus), price: bestPriceWithCard(p) ?? undefined, via });

type Post = Partial<Pick<typeof schema.dealPosts.$inferSelect, "channelId" | "externalId" | "fingerprint">> & Pick<typeof schema.dealPosts.$inferSelect, "text" | "previewTitle" | "storeLinks" | "links">;

async function hostBlocked(db: Database, host: string): Promise<boolean> {
  const row = await db.query.botState.findFirst({ where: and(eq(schema.botState.id, `noread:${host}`), gte(schema.botState.updatedAt, new Date(Date.now() - BLOCKED_MS))) });
  return !!row;
}

async function rememberBlocked(db: Database, host: string) {
  await db
    .insert(schema.botState)
    .values({ id: `noread:${host}`, updatedAt: new Date() })
    .onConflictDoUpdate({ target: schema.botState.id, set: { updatedAt: new Date() } });
}

export async function checkDealStock(db: Database, post: Post, fetchImpl: typeof safeFetch = safeFetch): Promise<DealStock> {
  const url = (post.storeLinks as { url: string }[])[0]?.url ?? buyLinks(post.links, [])[0];
  if (soldOutHeader(post.text) || (await groupSaysSoldOut(db, post))) return { state: "out", via: "grupo" };
  if (!url || !URL.canParse(url)) return { state: "unknown" };
  const host = new URL(url).hostname.replace(/^www\./, "");
  return { ...(await checkUrl(db, post, url, host, fetchImpl)), host };
}

/** ¿Alguien respondió que se agotó, a este mensaje o a la misma oferta en otro grupo? */
async function groupSaysSoldOut(db: Database, post: Post): Promise<boolean> {
  if (!post.channelId || post.externalId == null) return false;
  const rows = (await db.execute(sql`
    select r.text from deal_posts r join deal_posts o on o.channel_id = r.channel_id and o.external_id = r.reply_to
    where r.posted_at > now() - interval '2 days'
      and ((o.channel_id = ${post.channelId} and o.external_id = ${post.externalId})
        or (${post.fingerprint ?? null}::text is not null and o.fingerprint = ${post.fingerprint ?? null}))
    limit 50`)) as unknown as { text: string }[];
  return rows.some((r) => saysSoldOut(r.text));
}

async function checkUrl(db: Database, post: Post, url: string, host: string, fetchImpl: typeof safeFetch): Promise<DealStock> {
  const parsed = parseListingUrl(url);

  if (parsed.ok) {
    const l = await db.query.listings.findFirst({ where: and(eq(schema.listings.url, parsed.url), gte(schema.listings.lastCheckedAt, new Date(Date.now() - 3_600_000))) });
    if (l && l.stockStatus !== "unknown")
      return fromPrices({ priceNormal: l.priceNormal ?? undefined, priceOffer: l.priceOffer ?? undefined, priceCard: l.priceCard ?? undefined, stockStatus: l.stockStatus }, "reciente");
  }

  // Tienda que bloquea programas: solo SoloTodo (devuelve publicaciones disponibles; no aparecer no prueba nada).
  if (parsed.ok && parsed.mode === "extension") {
    if (!Object.values(SOLOTODO_STORES).includes(parsed.storeId)) return { state: "unknown" };
    const title = dealCard({ text: post.text, previewTitle: post.previewTitle, links: [url] }).title?.slice(0, 80);
    if (!title || title.length < 4) return { state: "unknown" };
    const offers = await solotodoSearch(title, politeSoloTodo({ fetch: (u, init) => fetchImpl(u, init) }), 8).catch(() => []);
    const hit = offers.find((o) => o.url === parsed.url);
    return hit ? fromPrices(hit, "solotodo") : { state: "unknown" };
  }
  // Link conocido que no es una ficha (portada, categoría): no hay un stock que mirar.
  if (!parsed.ok && parsed.reason !== "unsupported") return { state: "unknown" };
  if (await hostBlocked(db, host)) return { state: "unknown" };

  const adapter = parsed.ok ? adapterById(parsed.storeId) : undefined;
  if (parsed.ok && adapter && !isSiteStore(parsed.storeId)) {
    const store = await db.query.stores.findFirst({ where: eq(schema.stores.id, parsed.storeId) });
    if (!store || store.paused || (store.blockedUntil && store.blockedUntil > new Date())) return { state: "unknown" };
    try {
      const snap = await adapter.getProduct(parsed.url, {
        fetch: async (u, init) => {
          if (!(await robotsAllow(new URL(u)))) return new Response("", { status: 403 });
          await waitTurn(db, store.id, store.maxRequestsPerMin);
          return fetchImpl(u, init);
        },
      });
      return fromPrices(snap, "tienda");
    } catch (err) {
      const kind = (err as { kind?: string }).kind;
      if (kind === "not_found") return { state: "out", via: "tienda" };
      if (kind === "blocked") await rememberBlocked(db, host);
      return { state: "unknown" };
    }
  }

  const known = await db.query.stores.findFirst({ where: eq(schema.stores.id, siteStoreId(host)), columns: { paused: true } });
  if (known?.paused) return { state: "unknown" };
  const probe = await probeSite(url);
  if (probe.ok) {
    const found = fromPrices(probe.snapshot, "tienda");
    const said = dealCard({ text: post.text, links: [url] }).now;
    // Lector genérico: si el precio no se parece al del mensaje, leyó otra cosa (un menú, un cargo, otro producto).
    if (!said || !found.price || found.price < said * 0.4 || found.price > said * 3) return { state: "unknown" };
    return found;
  }
  if (probe.kind === "not_found") return { state: "out", via: "tienda" };
  if (probe.kind) await rememberBlocked(db, host);
  return { state: "unknown" };
}

/** Turno en el límite por minuto de la tienda (compartido con el worker). Si hay mucha fila, no se espera. */
async function waitTurn(db: Database, storeId: string, perMin: number) {
  const gap = 60 / Math.max(1, perMin);
  const [row] = (await db.execute(sql`
    update store_rate set next_allowed_at = greatest(now(), next_allowed_at) + make_interval(secs => ${gap})
    where store_id = ${storeId} and next_allowed_at < now() + interval '15 seconds'
    returning extract(epoch from next_allowed_at - make_interval(secs => ${gap}) - now())::float as wait
  `)) as unknown as { wait: number }[];
  if (!row) throw new Error("Tienda ocupada");
  if (row.wait > 0) await new Promise((r) => setTimeout(r, row.wait * 1000));
}

const ago = (d: Date) => {
  const min = Math.max(1, Math.round((Date.now() - d.getTime()) / 60_000));
  return min < 60 ? `${min} min` : `${Math.round(min / 60)} h`;
};

/** Línea para el aviso. `advertised`: precio del mensaje; con cupón no se compara (el precio baja en la caja). */
export function stockLine(s: DealStock, advertised: number | undefined, hasCoupon: boolean, postedAt?: Date): string {
  if (s.state !== "in") return `❔ Stock sin confirmar${postedAt ? ` · publicada hace ${ago(postedAt)}` : ""}`;
  const via = s.via === "solotodo" ? " según SoloTodo" : "";
  const higher = !hasCoupon && s.price != null && advertised != null && s.price > advertised * 1.1;
  return `✅ Con stock${via}${higher ? `\n⚠️ Ojo: ahora aparece a ${formatCLP(s.price)}` : ""}`;
}
