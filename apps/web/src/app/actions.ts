"use server";

import { EXTENSION_STORES, OPEN_SHOPS, adapters, siteStoreId, normalizeListingUrl, parseListingUrl, sanitizeCapture, type GoogleStoreOffer, type StockStatus } from "@rastreador/core";
import { schema } from "@rastreador/db";
import { addSiteAndTrack, siteStoreFor } from "@rastreador/db/sites";
import { bringHistory, saveRefs } from "@rastreador/db/product-history";
import { linkSoloTodo } from "@rastreador/db/solotodo";
import { resolveLink } from "@rastreador/db/telegram";
import { and, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { db } from "@/lib/db";
import { issueExtensionToken, revokeExtensionToken } from "@/lib/extension-token";
import { deliverSoon } from "@/lib/notify";
import { googleStoresFor } from "@/lib/search";
import { getUser } from "@/lib/supabase/server";
import { ensureTracked, recordCapture, takeRateLimit, userFollowsListing } from "@/lib/track";

/** `addSite`: el link es de una tienda que no conocemos; la web ofrece "Agregar este sitio". */
export type TrackResult = { error: string; addSite?: string } | undefined;

/** Historial previo, después de responder: la página del producto se abre al tiro y se actualiza sola. */
const historyLater = (productId: string) => after(() => bringHistory(db(), productId).catch((err: Error) => console.warn("Historial previo:", err.message.slice(0, 160))));

const SUPPORTED = [...adapters.map((a) => a.name), ...EXTENSION_STORES.map((s) => s.name)].join(", ");
const REASONS: Record<string, string> = {
  invalid: "Eso no parece un link válido.",
  unsupported: `Todavía no seguimos esa tienda. Por ahora: ${SUPPORTED}.`,
  not_product: "Ese link no es la ficha de un producto. Abre el producto y copia su link.",
};

/**
 * Seguir un producto pegando el link de la ficha. No hace scraping:
 * - tiendas de servidor: el worker trae el precio en la próxima pasada;
 * - tiendas de extensión: el precio llega cuando abres la ficha con la extensión (o lo ingresas a mano).
 */
export async function trackUrl(rawUrl: string): Promise<TrackResult> {
  const user = await getUser();
  if (!user) redirect(`/login?next=/`);

  let parsed = parseListingUrl(rawUrl);
  // Links acortados o de compartir (meli.la/…, links de afiliados): se sigue la redirección hasta la tienda.
  let finalUrl = rawUrl.trim();
  if (!parsed.ok && parsed.reason === "unsupported") {
    finalUrl = await resolveLink(finalUrl);
    parsed = parseListingUrl(finalUrl);
  }
  const d = db();
  if (!parsed.ok && parsed.reason === "unsupported") {
    // Tienda agregada antes desde la web: se sigue directo. Si no, se ofrece agregarla.
    const site = await siteStoreFor(d, finalUrl);
    if (site) parsed = { ok: true, url: normalizeListingUrl(finalUrl), storeId: site.id, storeName: site.name, mode: "server" };
    else return { error: "Esa tienda todavía no está en la app. Puedes agregarla tú: probamos si su página publica el precio.", addSite: finalUrl };
  }
  if (!parsed.ok) return { error: REASONS[parsed.reason] ?? "No pudimos usar ese link." };

  const store = await d.query.stores.findFirst({ where: eq(schema.stores.id, parsed.storeId) });
  if (!store?.enabled) return { error: `${parsed.storeName} todavía no está activa.` };

  const { productId } = await ensureTracked(d, user.id, parsed);
  historyLater(productId);
  revalidatePath("/seguimientos");
  redirect(`/producto/${productId}?nuevo=1`);
}

/** "Agregar este sitio": prueba la página, crea la tienda y sigue el producto con su primer precio. */
export async function addSite(rawUrl: string): Promise<TrackResult> {
  const user = await getUser();
  if (!user) redirect(`/login?next=/`);
  const r = await addSiteAndTrack(db(), user.id, rawUrl);
  if (!r.ok) return { error: r.error };
  historyLater(r.productId);
  revalidatePath("/seguimientos");
  redirect(`/producto/${r.productId}?nuevo=1`);
}

/** Seguir desde el botón del celular, con el precio que se ve en la página. Si ya lo sigues, guarda el precio nuevo. */
export async function followFromPhone(input: unknown): Promise<TrackResult> {
  const user = await getUser();
  if (!user) redirect("/login?next=/leer");
  const d = db();
  if (!(await takeRateLimit(d, `ingest:${user.id}`, 60, 60))) return { error: "Hiciste muchas seguidas. Espera un minuto." };
  const capture = sanitizeCapture(input);
  const parsed = capture && parseListingUrl(capture.url);
  if (!capture || !parsed?.ok) return { error: "No pude leer esa página. Ábrela de nuevo y toca el botón otra vez." };
  capture.url = parsed.url;
  const ids = await ensureTracked(d, user.id, parsed, capture);
  const { changed } = await recordCapture(d, ids.listingId, capture, "extension", user.id);
  if (changed) deliverSoon();
  historyLater(ids.productId);
  revalidatePath("/seguimientos");
  redirect(`/producto/${ids.productId}?nuevo=1`);
}

/** Dejar de seguir. Archiva el listing si ya nadie lo sigue (el worker deja de revisarlo). */
export async function unwatch(productId: string): Promise<void> {
  await unwatchHere(productId);
  redirect("/seguimientos");
}

/** Lo mismo, sin salir de la página (el botón de cada tarjeta). */
export async function unwatchHere(productId: string): Promise<void> {
  const user = await getUser();
  if (!user) redirect("/login");
  const d = db();
  await d.transaction(async (tx) => {
    const [watch] = await tx
      .delete(schema.watches)
      .where(and(eq(schema.watches.userId, user.id), eq(schema.watches.productId, productId)))
      .returning();
    if (!watch) return;
    await tx.execute(sql`
      update listings l set status = 'archived'
      where l.product_id = ${productId}
        and not exists (
          select 1 from watch_listings wl join watches w on w.id = wl.watch_id
          where wl.listing_id = l.id and w.active
        )
    `);
  });
  revalidatePath("/seguimientos");
}

function clpFromForm(v: FormDataEntryValue | null): number | undefined {
  const raw = String(v ?? "").replace(/[^\d]/g, "");
  const n = raw ? Number.parseInt(raw, 10) : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

export type ManualResult = { ok: true } | { error: string } | undefined;

/** "Actualizar precio a mano": cuando nada más funciona. Se guarda con source = manual. */
export async function manualPrice(listingId: string, _prev: ManualResult, formData: FormData): Promise<ManualResult> {
  const user = await getUser();
  if (!user) redirect("/login");
  const d = db();
  if (!(await userFollowsListing(d, user.id, listingId))) return { error: "No sigues esta publicación." };
  const listing = await d.query.listings.findFirst({ where: eq(schema.listings.id, listingId) });
  if (!listing) return { error: "No encontramos la publicación." };

  const stock = String(formData.get("stock") ?? "in_stock") as StockStatus;
  const capture = sanitizeCapture({
    url: listing.url,
    title: listing.title,
    priceNormal: clpFromForm(formData.get("normal")),
    priceOffer: clpFromForm(formData.get("offer")),
    priceCard: clpFromForm(formData.get("card")),
    cardName: clpFromForm(formData.get("card")) ? (listing.cardName ?? "Tarjeta de la tienda") : undefined,
    stockStatus: stock,
  });
  if (!capture) return { error: "Ingresa al menos un precio (en pesos, sin decimales)." };
  if (capture.priceOffer && capture.priceNormal && capture.priceOffer >= capture.priceNormal) {
    return { error: "La oferta debería ser menor que el precio normal." };
  }
  const { changed } = await recordCapture(d, listingId, capture, "manual", user.id);
  if (changed) deliverSoon();
  revalidatePath(`/producto/${listing.productId}`);
  revalidatePath("/seguimientos");
  return { ok: true };
}

export type TokenResult = { token: string } | { error: string } | undefined;

/** Genera (o regenera) el token de la extensión. El anterior deja de funcionar. */
export async function createExtensionToken(): Promise<TokenResult> {
  const user = await getUser();
  if (!user) redirect("/login");
  const token = await issueExtensionToken(db(), user.id);
  revalidatePath("/configuracion");
  return { token };
}

export async function deleteExtensionToken(): Promise<void> {
  const user = await getUser();
  if (!user) redirect("/login");
  await revokeExtensionToken(db(), user.id);
  revalidatePath("/configuracion");
}

export interface FollowItem {
  url: string;
  title: string;
  brand?: string;
  imageUrl?: string;
  priceNormal?: number;
  priceOffer?: number;
  priceCard?: number;
  cardName?: string;
  stockStatus?: string;
  seller?: string;
  sellerType?: string;
  solotodoEntityId?: number;
  /** Precio más bajo registrado que mostró el buscador. */
  history?: { minPrice?: number; minDate?: string };
  /** Precio que mostró Google (no lo leyó la extensión). */
  viaGoogle?: boolean;
}

/** Links directos de las tiendas que venden un producto encontrado con Google Shopping. */
export async function findGoogleStores(query: string, productUrl: string): Promise<{ stores?: GoogleStoreOffer[]; error?: string }> {
  const user = await getUser();
  if (!user) redirect("/login?next=/buscar");
  try {
    const stores = await googleStoresFor(user.id, String(query).slice(0, 120), String(productUrl).slice(0, 4000));
    return stores.length ? { stores } : { error: "Google no dio el link directo de ninguna tienda chilena para este producto." };
  } catch (err) {
    return { error: (err as Error).message === "límite diario" ? "Llegaste al máximo de 40 consultas a Google por hoy." : "Google no respondió. Prueba de nuevo en un rato." };
  }
}

/**
 * Seguir un grupo de la búsqueda: UN producto con las tiendas que elegiste.
 * El precio del listado queda como primer punto del historial (se confirma en la próxima revisión o visita).
 */
export async function followGroup(items: FollowItem[]): Promise<TrackResult> {
  const user = await getUser();
  if (!user) redirect("/login?next=/buscar");
  const d = db();
  let productId: string | undefined;
  // Tiendas que la app no conoce: se suman al final, al mismo producto.
  const unknown: string[] = [];
  for (const it of items.slice(0, 10)) {
    const parsed = parseListingUrl(it.url);
    if (!parsed.ok) {
      if (it.sellerType === "store" && URL.canParse(it.url)) unknown.push(it.url);
      continue;
    }
    const cap = sanitizeCapture({ ...it, url: parsed.url, stockStatus: it.stockStatus ?? "unknown" });
    const ids = await ensureTracked(d, user.id, parsed, cap ?? { title: it.title }, productId);
    productId ??= ids.productId;
    const viaSoloTodo = Number.isInteger(it.solotodoEntityId) && (it.solotodoEntityId ?? 0) > 0;
    if (viaSoloTodo) await linkSoloTodo(d, [{ listingId: ids.listingId, entityId: it.solotodoEntityId! }]);
    // El más bajo registrado que ya trajo el buscador (Apify): se guarda como referencia.
    if (it.history?.minPrice && it.history.minDate) await saveRefs(d, ids.productId, [{ source: "registro", store: parsed.storeName, day: String(it.history.minDate), price: Number(it.history.minPrice) }]).catch(() => {});
    if (cap) await recordCapture(d, ids.listingId, cap, viaSoloTodo || it.viaGoogle ? "feed" : parsed.mode === "server" ? "server" : "extension", user.id);
  }
  if (!productId) {
    // Tiendas del buscador que aún no están en la base ("web:dominio"): se agregan al seguir el primer producto.
    const shop = items.find((it) => URL.canParse(it.url) && OPEN_SHOPS.some((s) => s.id === siteStoreId(new URL(it.url).hostname)));
    // O una tienda que encontró Google y la app aún no conoce: se prueba si su página publica el precio.
    const site = shop ?? items.find((it) => it.viaGoogle && URL.canParse(it.url));
    const added = site && (await addSiteAndTrack(d, user.id, site.url));
    if (added && !added.ok) return { error: added.error };
    productId = added?.productId;
  }
  for (const url of unknown.slice(0, 4)) {
    const added = await addSiteAndTrack(d, user.id, url, productId).catch(() => undefined);
    if (added?.ok) productId ??= added.productId;
  }
  if (!productId) return { error: "No pudimos seguir esas publicaciones." };
  historyLater(productId);
  revalidatePath("/seguimientos");
  redirect(`/producto/${productId}?nuevo=1`);
}
