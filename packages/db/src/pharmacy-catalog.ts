import { CATALOG_PHARMACIES, foldText, medicineWords, QUICK_MEDICINES, type CatalogEntry, type CatalogPharmacy, type MedicineOffer } from "@rastreador/core";
import { and, asc, desc, eq, gte, isNotNull, like, sql } from "drizzle-orm";
import type { Database } from "./client";
import * as schema from "./schema";

const t = schema.pharmacyItems;
const searchText = (...parts: (string | null | undefined)[]) => foldText(parts.filter(Boolean).join(" ")).slice(0, 600);

/** Guarda las fichas del mapa. Las que ya estaban solo se marcan como vistas (no se pisa su nombre ni su precio). */
export async function saveCatalogEntries(db: Database, pharmacy: CatalogPharmacy["id"], entries: CatalogEntry[]): Promise<void> {
  const unique = [...new Map(entries.map((e) => [e.url, e])).values()];
  for (let i = 0; i < unique.length; i += 500)
    await db
      .insert(t)
      .values(unique.slice(i, i + 500).map((e) => ({ url: e.url, pharmacy, title: e.title, search: searchText(e.title), common: e.common })))
      .onConflictDoUpdate({ target: t.url, set: { seenAt: sql`now()`, common: sql`excluded.common` } });
}

/** Marcas (primera palabra) de los remedios que ya tienen precio en cualquier farmacia. */
export async function knownBrands(db: Database): Promise<Set<string>> {
  const word = sql<string>`substring(${t.search} from '^[a-z]{5,}')`;
  const rows = await db.selectDistinct({ word }).from(t).where(isNotNull(t.priceNormal));
  return new Set(rows.flatMap((r) => r.word ?? []));
}

/** ¿Hace cuánto se leyó el mapa? Una vez al día basta. */
export async function catalogIsFresh(db: Database, pharmacy: string): Promise<boolean> {
  const [r] = await db.select({ url: t.url }).from(t).where(and(eq(t.pharmacy, pharmacy), gte(t.seenAt, sql`now() - interval '20 hours'`))).limit(1);
  return !!r;
}

/** A quién le toca: primero lo que nunca se ha visto (y de eso, lo más común), después lo más antiguo. */
export async function nextCatalogItems(db: Database, pharmacy: string, limit: number): Promise<string[]> {
  const rows = await db
    .select({ url: t.url })
    .from(t)
    .where(and(eq(t.pharmacy, pharmacy), gte(t.seenAt, sql`now() - interval '3 days'`), sql`(${t.triedAt} is null or ${t.triedAt} < now() - interval '12 hours')`))
    .orderBy(sql`${t.triedAt} asc nulls first`, desc(sql`${t.search} ~ ${QUICK_MEDICINES.map((m) => medicineWords(m)[0]).join("|")}`), desc(t.common), asc(t.url))
    .limit(limit);
  return rows.map((r) => r.url);
}

/** Resultado de leer una ficha. Sin oferta (agotado, retirado o sin precio): deja de mostrarse. */
export async function saveCatalogPrice(db: Database, url: string, offer: MedicineOffer | undefined): Promise<void> {
  await db
    .update(t)
    .set(
      offer
        ? {
            title: offer.title,
            brand: offer.brand ?? null,
            active: offer.active ?? null,
            search: searchText(offer.title, offer.active, offer.brand),
            priceNormal: offer.priceNormal ?? null,
            priceOffer: offer.priceOffer ?? null,
            priceCard: offer.priceCard ?? null,
            inStock: offer.stockStatus !== "out_of_stock",
            programs: offer.programs ?? [],
            checkedAt: sql`now()`,
            triedAt: sql`now()`,
          }
        : { inStock: false, triedAt: sql`now()` },
    )
    .where(eq(t.url, url));
}

/** Nombres para sugerir al escribir. Son unos 700 KB: quien la use debe guardar el resultado (cambia poco). */
export async function catalogTitles(db: Database): Promise<{ title: string; exact: boolean }[]> {
  return db.select({ title: t.title, exact: sql<boolean>`${t.checkedAt} is not null` }).from(t).where(gte(t.seenAt, sql`now() - interval '7 days'`));
}

/** Remedios del catálogo que nombran lo buscado, con precio de los últimos 4 días. No guarda la búsqueda. */
export async function searchCatalog(db: Database, query: string): Promise<{ store: string; ok: boolean; offers: MedicineOffer[] }[]> {
  // Igual que `compareMedicines`: una letra menos al final ("omeprazole" = "omeprazol"). Las palabras son solo a-z y 0-9.
  const words = medicineWords(query).map((w) => (w.length > 5 ? w.slice(0, -1) : w));
  if (!words.length) return [];
  const rows = await db
    .select({ url: t.url, pharmacy: t.pharmacy, title: t.title, brand: t.brand, active: t.active, priceNormal: t.priceNormal, priceOffer: t.priceOffer, priceCard: t.priceCard, programs: t.programs, checkedAt: t.checkedAt })
    .from(t)
    .where(and(...words.map((w) => like(t.search, `%${w}%`)), isNotNull(t.priceNormal), eq(t.inStock, true), gte(t.checkedAt, sql`now() - interval '4 days'`)))
    .orderBy(asc(sql`coalesce(${t.priceOffer}, ${t.priceNormal})`))
    .limit(300);
  return CATALOG_PHARMACIES.map((p) => ({
    store: p.name,
    ok: true,
    offers: rows
      .filter((r) => r.pharmacy === p.id)
      .map((r) => ({
        storeId: p.id,
        url: r.url,
        title: r.title,
        brand: r.brand ?? undefined,
        active: r.active ?? undefined,
        priceNormal: r.priceNormal ?? undefined,
        priceOffer: r.priceOffer ?? undefined,
        priceCard: r.priceCard ?? undefined,
        ...(r.programs.length && { programs: r.programs }),
        stockStatus: "in_stock" as const,
        checkedAt: r.checkedAt!,
      })),
  }));
}
