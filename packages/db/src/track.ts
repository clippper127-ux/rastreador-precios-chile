import {
  duplicatePairs,
  findTwin,
  hasPriceStateChanged,
  titleFromUrl,
  type CapturedProduct,
  type OwnedProduct,
  type PriceSource,
} from "@rastreador/core";
import { queueAlertsForSnapshot } from "./alerts";
import type { Database } from "./client";
import * as schema from "./schema";
import { and, eq, sql } from "drizzle-orm";

/*
 * Escrituras compartidas por el buscador (pegar link), la API de la extensión y el ingreso manual.
 * Reciben siempre el userId de una sesión o token validado.
 */

export interface ListingRef {
  url: string;
  storeId: string;
  storeName: string;
}

function slugTitle(url: string, fallback: string) {
  // El tramo del link con más palabras ("…/zapatilla-unisex-brooklyn-ls-vans/p" → no "p").
  const best = titleFromUrl(url);
  if (best) return best;
  const last = new URL(url).pathname.split("/").filter(Boolean);
  const slug = decodeURIComponent(
    // Falabella: /product/{id}/{slug}/{sku} → el slug es el penúltimo.
    last.length >= 3 && /^\d+$/.test(last[last.length - 1]!) ? last[last.length - 2]! : last[last.length - 1] ?? "",
  )
    .replace(/\.html$/, "")
    .replace(/-?\d{6,}p?$/, "")
    .replace(/[-_]+/g, " ")
    .trim();
  return slug || fallback;
}

/** Crea (si hace falta) producto + listing y deja al usuario siguiéndolo. Devuelve los ids. */
export async function ensureTracked(
  db: Database,
  userId: string,
  ref: ListingRef,
  hint?: Pick<CapturedProduct, "title" | "brand" | "imageUrl" | "ean">,
  /** Para seguir un grupo de búsqueda: agrega esta tienda al producto ya creado. */
  intoProductId?: string,
): Promise<{ productId: string; listingId: string }> {
  return db.transaction(async (tx) => {
    let listing = await tx.query.listings.findFirst({ where: eq(schema.listings.url, ref.url) });
    if (listing && intoProductId && listing.productId !== intoProductId) {
      // El link ya existe en otro producto. Se mueve solo si no le quita nada a nadie:
      // ese producto tiene únicamente este link y ninguna otra persona lo sigue.
      const oldId = listing.productId;
      const [counts] = (await tx.execute(sql`
        select
          (select count(*) from watches where product_id = ${oldId} and user_id <> ${userId})::int as others,
          (select count(*) from listings where product_id = ${oldId})::int as links
      `)) as unknown as { others: number; links: number }[];
      if (counts?.others === 0 && counts.links === 1) {
        await tx.update(schema.listings).set({ productId: intoProductId }).where(eq(schema.listings.id, listing.id));
        await tx.delete(schema.watches).where(and(eq(schema.watches.userId, userId), eq(schema.watches.productId, oldId)));
        await tx.delete(schema.products).where(eq(schema.products.id, oldId));
        listing = { ...listing, productId: intoProductId };
      }
    }
    if (!listing) {
      const name = hint?.title ?? `Pendiente: ${slugTitle(ref.url, ref.storeName)}`;
      // ¿Ya sigue este mismo modelo en otra tienda? Entonces se suma a esa tarjeta en vez de crear otra.
      const twin = intoProductId
        ? undefined
        : findTwin(
            {
              productId: "",
              brand: hint?.brand,
              ean: hint?.ean,
              links: [{ storeId: ref.storeId, url: ref.url, title: hint?.title ?? slugTitle(ref.url, "") }],
            },
            await ownedProducts(tx, userId),
          );
      const [product] = intoProductId || twin
        ? [{ id: (intoProductId ?? twin)! }]
        : await tx
            .insert(schema.products)
            .values({ canonicalName: name, brand: hint?.brand ?? null, imageUrl: hint?.imageUrl ?? null })
            .returning();
      [listing] = await tx
        .insert(schema.listings)
        .values({
          productId: product!.id,
          storeId: ref.storeId,
          url: ref.url,
          title: hint?.title ?? slugTitle(ref.url, "Pendiente"),
          imageUrl: hint?.imageUrl ?? null,
        })
        .returning();
    } else if (listing.status === "archived") {
      await tx
        .update(schema.listings)
        .set({ status: "active", nextCheckAt: sql`now()` })
        .where(eq(schema.listings.id, listing.id));
    }

    const [watch] = await tx
      .insert(schema.watches)
      .values({ userId, productId: listing!.productId })
      .onConflictDoUpdate({ target: [schema.watches.userId, schema.watches.productId], set: { active: true } })
      .returning();
    await tx
      .insert(schema.watchListings)
      .values({ watchId: watch!.id, listingId: listing!.id })
      .onConflictDoUpdate({
        target: [schema.watchListings.watchId, schema.watchListings.listingId],
        set: { enabled: true },
      });
    return { productId: listing!.productId, listingId: listing!.id };
  });
}

/**
 * Registra un precio capturado (extensión o manual) en un listing existente.
 * Igual que el worker: snapshot solo si cambió precio o stock; siempre actualiza "último chequeo".
 */
export async function recordCapture(
  db: Database,
  listingId: string,
  cap: CapturedProduct,
  source: Extract<PriceSource, "server" | "extension" | "manual" | "feed">,
  userId: string | null,
): Promise<{ changed: boolean; snapshotId?: number }> {
  const listing = await db.query.listings.findFirst({ where: eq(schema.listings.id, listingId) });
  if (!listing) return { changed: false };

  const prev = {
    priceNormal: listing.priceNormal ?? undefined,
    priceOffer: listing.priceOffer ?? undefined,
    priceCard: listing.priceCard ?? undefined,
    cardName: listing.cardName ?? undefined,
    stockStatus: listing.stockStatus,
  };
  const changed = listing.lastCheckedAt == null || hasPriceStateChanged(prev, cap);
  const now = new Date();
  let snapshotId: number | undefined;

  await db.transaction(async (tx) => {
    if (changed) {
      const [snap] = await tx.insert(schema.priceSnapshots).values({
        listingId,
        observedAt: now,
        priceNormal: cap.priceNormal ?? null,
        priceOffer: cap.priceOffer ?? null,
        priceCard: cap.priceCard ?? null,
        cardName: cap.cardName ?? null,
        stockStatus: cap.stockStatus,
        source,
        reportedBy: userId,
      }).returning({ id: schema.priceSnapshots.id });
      snapshotId = snap?.id;
    }
    await tx
      .update(schema.listings)
      .set({
        // El ingreso manual no trae título/imagen nuevos: conserva los actuales.
        title: source === "manual" ? listing.title : cap.title,
        imageUrl: cap.imageUrl ?? listing.imageUrl,
        externalId: cap.sku ?? listing.externalId,
        ean: cap.ean ?? listing.ean,
        seller: cap.seller ?? listing.seller,
        sellerType: cap.sellerType ?? listing.sellerType,
        priceNormal: cap.priceNormal ?? null,
        priceOffer: cap.priceOffer ?? null,
        priceCard: cap.priceCard ?? null,
        cardName: cap.cardName ?? null,
        stockStatus: cap.stockStatus,
        lastSource: source,
        lastCheckedAt: now,
        ...(changed && { lastChangedAt: now }),
        lastError: null,
      })
      .where(eq(schema.listings.id, listingId));

    if (source !== "manual") {
      await tx.execute(sql`
        update products set
          canonical_name = case when canonical_name like 'Pendiente:%' then ${cap.title} else canonical_name end,
          brand = coalesce(brand, ${cap.brand ?? null}),
          image_url = coalesce(image_url, ${cap.imageUrl ?? null})
        where id = ${listing.productId}
      `);
    }
  });

  if (snapshotId != null) {
    await queueAlertsForSnapshot(db, {
      listingId,
      snapshotId,
      prev: listing.lastCheckedAt == null ? null : prev,
      next: cap,
      sellerType: cap.sellerType ?? listing.sellerType,
    });
  }
  return { changed, snapshotId };
}

type Exec = Pick<Database, "execute">;

/** Productos que el usuario sigue, con sus links (para reconocer el mismo modelo en otra tienda). */
export async function ownedProducts(db: Exec, userId: string): Promise<OwnedProduct[]> {
  const rows = (await db.execute(sql`
    select p.id, p.brand, p.ean, l.store_id, l.url, l.title
    from watches w
    join products p on p.id = w.product_id
    join listings l on l.product_id = p.id and l.status <> 'archived'
    where w.user_id = ${userId} and w.active
  `)) as unknown as { id: string; brand: string | null; ean: string | null; store_id: string; url: string; title: string }[];
  const byId = new Map<string, OwnedProduct>();
  for (const r of rows) {
    const p = byId.get(r.id) ?? { productId: r.id, brand: r.brand, ean: r.ean, links: [] };
    p.links.push({ storeId: r.store_id, url: r.url, title: r.title });
    byId.set(r.id, p);
  }
  return [...byId.values()];
}

/**
 * Une `dropId` dentro de `keepId` para este usuario: mueve links, tiendas seguidas, alertas y listas.
 * Solo si nadie más sigue `dropId` (no se le cambia la lista a otra persona). Devuelve si unió.
 */
export async function mergeProducts(db: Database, userId: string, keepId: string, dropId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [c] = (await tx.execute(sql`
      select (select count(*) from watches where product_id = ${dropId} and user_id <> ${userId})::int as others
    `)) as unknown as { others: number }[];
    if (!c || c.others > 0) return false;
    const [keep] = await tx
      .insert(schema.watches)
      .values({ userId, productId: keepId })
      .onConflictDoUpdate({ target: [schema.watches.userId, schema.watches.productId], set: { active: true } })
      .returning();
    const drop = await tx.query.watches.findFirst({ where: and(eq(schema.watches.userId, userId), eq(schema.watches.productId, dropId)) });
    await tx.update(schema.listings).set({ productId: keepId }).where(eq(schema.listings.productId, dropId));
    if (drop) {
      await tx.execute(sql`
        insert into watch_listings (watch_id, listing_id, enabled, target_armed)
        select ${keep!.id}, listing_id, enabled, target_armed from watch_listings where watch_id = ${drop.id}
        on conflict do nothing
      `);
      await tx.execute(sql`update alerts set watch_id = ${keep!.id} where watch_id = ${drop.id}`);
      await tx.execute(sql`
        insert into collection_items (collection_id, watch_id)
        select collection_id, ${keep!.id} from collection_items where watch_id = ${drop.id}
        on conflict do nothing
      `);
      // Objetivo de precio: si solo el que se une tenía uno, se conserva.
      if (keep!.targetPrice == null && drop.targetPrice != null) {
        await tx.update(schema.watches).set({ targetPrice: drop.targetPrice }).where(eq(schema.watches.id, keep!.id));
      }
    }
    await tx.execute(sql`
      update products k set
        brand = coalesce(k.brand, d.brand),
        ean = coalesce(k.ean, d.ean),
        image_url = coalesce(k.image_url, d.image_url),
        canonical_name = case when k.canonical_name like 'Pendiente:%' then d.canonical_name else k.canonical_name end
      from products d where k.id = ${keepId} and d.id = ${dropId}
    `);
    await tx.delete(schema.products).where(eq(schema.products.id, dropId));
    return true;
  });
}

/**
 * Unir a mano (botón en el detalle): `otherId` se une dentro de `currentId`. Ambas tarjetas tienen que ser del
 * usuario. Si otra persona sigue `otherId`, se intenta al revés (la actual entra en la otra).
 * Devuelve la tarjeta que quedó o un error para mostrar.
 */
export async function joinProductsByHand(
  db: Database,
  userId: string,
  currentId: string,
  otherId: string,
): Promise<{ productId: string } | { error: string }> {
  if (currentId === otherId) return { error: "Es la misma tarjeta." };
  const mine = new Set((await ownedProducts(db, userId)).map((p) => p.productId));
  if (!mine.has(currentId) || !mine.has(otherId)) return { error: "Solo puedes unir tarjetas que sigues." };
  if (await mergeProducts(db, userId, currentId, otherId)) return { productId: currentId };
  if (await mergeProducts(db, userId, otherId, currentId)) return { productId: otherId };
  return { error: "Otras personas siguen estas dos tarjetas, así que no se pueden unir sin cambiar su lista." };
}

/**
 * Separar una tienda de una tarjeta (deshacer una unión equivocada): la tienda pasa a una tarjeta nueva,
 * con su historial, su tienda seguida y sus alertas. Solo si nadie más sigue la tarjeta.
 */
export async function splitListing(
  db: Database,
  userId: string,
  productId: string,
  listingId: string,
): Promise<{ productId: string } | { error: string }> {
  return db.transaction(async (tx) => {
    const watch = await tx.query.watches.findFirst({ where: and(eq(schema.watches.userId, userId), eq(schema.watches.productId, productId)) });
    if (!watch) return { error: "Solo puedes separar tiendas de tarjetas que sigues." };
    const listing = await tx.query.listings.findFirst({ where: and(eq(schema.listings.id, listingId), eq(schema.listings.productId, productId)) });
    if (!listing) return { error: "Esa tienda no está en esta tarjeta." };
    const [c] = (await tx.execute(sql`
      select
        (select count(*) from listings where product_id = ${productId})::int as links,
        (select count(*) from watches where product_id = ${productId} and user_id <> ${userId})::int as others
    `)) as unknown as { links: number; others: number }[];
    if ((c?.links ?? 0) < 2) return { error: "La tarjeta tiene una sola tienda: no hay nada que separar." };
    if ((c?.others ?? 0) > 0) return { error: "Otra persona también sigue esta tarjeta, así que no se puede separar." };
    const product = await tx.query.products.findFirst({ where: eq(schema.products.id, productId) });
    const [created] = await tx
      .insert(schema.products)
      .values({ canonicalName: listing.title, brand: product?.brand ?? null, imageUrl: listing.imageUrl ?? product?.imageUrl ?? null })
      .returning({ id: schema.products.id });
    await tx.update(schema.listings).set({ productId: created!.id }).where(eq(schema.listings.id, listingId));
    const [newWatch] = await tx
      .insert(schema.watches)
      .values({
        userId,
        productId: created!.id,
        dropPct: watch.dropPct,
        notifyAllTimeLow: watch.notifyAllTimeLow,
        notifyRestock: watch.notifyRestock,
        priceBasis: watch.priceBasis,
        excludeThirdParty: watch.excludeThirdParty,
        channels: watch.channels,
      })
      .returning({ id: schema.watches.id });
    await tx.execute(sql`update watch_listings set watch_id = ${newWatch!.id} where watch_id = ${watch.id} and listing_id = ${listingId}`);
    await tx.execute(sql`update alerts set watch_id = ${newWatch!.id} where watch_id = ${watch.id} and listing_id = ${listingId}`);
    return { productId: created!.id };
  });
}

/** Junta en una sola tarjeta los productos repetidos de la lista del usuario. Devuelve cuántos unió. */
export async function joinDuplicates(db: Database, userId: string): Promise<number> {
  let merged = 0;
  for (let pass = 0; pass < 5; pass++) {
    const pairs = duplicatePairs(await ownedProducts(db, userId));
    if (!pairs.length) break;
    let any = false;
    for (const [keep, drop] of pairs) {
      if (await mergeProducts(db, userId, keep, drop)) {
        merged++;
        any = true;
      }
    }
    if (!any) break;
  }
  return merged;
}

/** ¿El usuario sigue este listing? */
export async function userFollowsListing(db: Database, userId: string, listingId: string): Promise<boolean> {
  const rows = await db
    .select({ id: schema.watches.id })
    .from(schema.watchListings)
    .innerJoin(schema.watches, eq(schema.watches.id, schema.watchListings.watchId))
    .where(
      and(
        eq(schema.watchListings.listingId, listingId),
        eq(schema.watches.userId, userId),
        eq(schema.watches.active, true),
        eq(schema.watchListings.enabled, true),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** Ventana fija: true si todavía hay cupo. Atómico en Postgres (sirve con varias instancias de Vercel). */
export async function takeRateLimit(db: Database, key: string, limit: number, windowSec: number): Promise<boolean> {
  const [row] = await db.execute<{ count: number }>(sql`
    insert into rate_limits (key, window_start, count)
    values (${key}, to_timestamp(floor(extract(epoch from now()) / ${windowSec}) * ${windowSec}), 1)
    on conflict (key, window_start) do update set count = rate_limits.count + 1
    returning count
  `);
  // Limpieza perezosa de ventanas viejas (barato: índice por PK).
  if (Math.random() < 0.02) await db.execute(sql`delete from rate_limits where window_start < now() - interval '1 day'`);
  return (row?.count ?? 0) <= limit;
}
