import { bestPriceNoCard, cleanBenefit, couponFor, formatCLP } from "@rastreador/core";
import { and, desc, eq, gte, isNotNull, isNull, sql } from "drizzle-orm";
import type { Transport } from "./alerts";
import type { Database } from "./client";
import { takeRateLimit } from "./rate-limit";
import * as schema from "./schema";

/*
 * Cupones para lo que sigues: cuando un canal o grupo de la persona publica un cupón de una tienda donde sigue un
 * producto y podría servirle (compra mínima y categoría, ver couponFor), se le avisa una sola vez.
 */

/** Más antiguo que esto ya no se sugiere: en Chile duran un par de días. */
const FRESH_DAYS = 3;
/** Mensajes al día, para que un día de muchos cupones no llene el chat. */
const PER_DAY = 4;

export interface ProductCoupon {
  id: number;
  code: string;
  store: string;
  benefit: string;
  minPurchase: number | null;
  lastSeenAt: Date;
  products: { id: string; name: string; price: number | null }[];
}

export async function productCoupons(db: Database, userId: string): Promise<ProductCoupon[]> {
  const c = schema.dealCoupons;
  const s = schema.dealSubscriptions;
  const l = schema.listings;
  const [coupons, followed] = await Promise.all([
    db
      .select({ id: c.id, code: c.code, store: c.store, benefit: c.benefit, minPurchase: c.minPurchase, lastSeenAt: c.lastSeenAt })
      .from(c)
      .innerJoin(s, and(eq(s.channelId, c.channelId), eq(s.userId, userId), eq(s.enabled, true)))
      .where(and(isNotNull(c.store), isNotNull(c.benefit), isNull(c.expiredAt), gte(c.lastSeenAt, new Date(Date.now() - FRESH_DAYS * 86_400_000))))
      .orderBy(desc(c.lastSeenAt))
      .limit(120),
    db
      .select({ id: schema.products.id, name: schema.products.canonicalName, store: schema.stores.name, normal: l.priceNormal, offer: l.priceOffer, stock: l.stockStatus })
      .from(schema.watches)
      .innerJoin(schema.products, eq(schema.products.id, schema.watches.productId))
      .innerJoin(schema.watchListings, and(eq(schema.watchListings.watchId, schema.watches.id), eq(schema.watchListings.enabled, true)))
      .innerJoin(l, and(eq(l.id, schema.watchListings.listingId), eq(l.status, "active")))
      .innerJoin(schema.stores, eq(schema.stores.id, l.storeId))
      .where(and(eq(schema.watches.userId, userId), eq(schema.watches.active, true))),
  ]);
  return coupons.flatMap((x) => {
    const products = new Map<string, ProductCoupon["products"][number]>();
    for (const f of followed) {
      if (f.stock === "out_of_stock" || f.stock === "discontinued" || products.has(f.id)) continue;
      const name = f.name.replace(/^Pendiente:\s*/, "");
      const price = bestPriceNoCard({ priceNormal: f.normal ?? undefined, priceOffer: f.offer ?? undefined }) ?? null;
      if (couponFor({ title: name, price, store: f.store }, [{ code: x.code, store: x.store!, benefit: x.benefit, minPurchase: x.minPurchase }])) products.set(f.id, { id: f.id, name, price });
    }
    return products.size ? [{ ...x, store: x.store!, benefit: cleanBenefit(x.benefit!) || x.benefit!, products: [...products.values()] }] : [];
  });
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function couponAlert(list: ProductCoupon[], appUrl: string): { html: string; plain: string } {
  const base = appUrl.replace(/\/+$/, "");
  const shown = list.slice(0, 5);
  const blocks = shown.map((c) => {
    const more = c.products.length - 3;
    return [
      `<code>${esc(c.code)}</code> · <b>${esc(c.store)}</b>`,
      `${esc(cut(c.benefit, 110))}${c.minPurchase ? ` · compra mínima ${formatCLP(c.minPurchase)}` : ""}`,
      ...c.products.slice(0, 3).map((p) => `• <a href="${esc(`${base}/producto/${p.id}`)}">${esc(cut(p.name, 70))}</a>${p.price ? `: ${formatCLP(p.price)}` : ""}`),
      more > 0 ? `y ${more} más que sigues` : "",
    ]
      .filter(Boolean)
      .join("\n");
  });
  const title = list.length === 1 ? "Cupón que puede servir para algo que sigues" : "Cupones que pueden servir para lo que sigues";
  const rest = list.length > shown.length ? `\n\nY ${list.length - shown.length} más en ${base}/radar` : "";
  const html = `🎟️ <b>${title}</b>\n\n${blocks.join("\n\n")}${rest}\n\n<i>Revisa las condiciones antes de pagar. Toca el código para copiarlo.</i>`;
  return { html, plain: html.replace(/<a href="([^"]+)">([^<]+)<\/a>/g, "$2 ($1)").replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&") };
}

/** Avisa los cupones nuevos que sirven para lo que cada persona sigue. */
export async function notifyProductCoupons(db: Database, appUrl: string, transport: Transport): Promise<number> {
  const p = schema.profiles;
  // Barato en la mayoría de las pasadas: sin cupones nuevos no se lee nada más.
  const [newest] = await db.select({ id: sql<number>`coalesce(max(${schema.dealCoupons.id}), 0)::int` }).from(schema.dealCoupons);
  const last = newest?.id ?? 0;
  const people = await db
    .select({ id: p.id, chat: p.telegramChatId, cursor: p.couponAlertLastId })
    .from(p)
    .where(and(isNotNull(p.telegramChatId), eq(p.couponAlerts, true), eq(p.pauseAlerts, false), eq(p.pauseRadar, false), sql`${p.couponAlertLastId} < ${last}`));
  let sent = 0;
  for (const x of people) {
    const fresh = (await productCoupons(db, x.id)).filter((c) => c.id > x.cursor && c.id <= last);
    // Se reserva antes de mandar: si el PC y GitHub corren a la vez, solo uno avisa.
    const claimed = await db.update(p).set({ couponAlertLastId: last }).where(and(eq(p.id, x.id), eq(p.couponAlertLastId, x.cursor))).returning({ id: p.id });
    if (!claimed.length || !fresh.length || !(await takeRateLimit(db, `cupon-seguido:${x.id}`, PER_DAY, 86_400))) continue;
    const { html, plain } = couponAlert(fresh, appUrl);
    try {
      if (transport.telegramRich) await transport.telegramRich(x.chat!, html, undefined, [[{ text: "🔕 No avisarme de cupones", callback_data: "cupseg:off" }]]);
      else await transport.telegram(x.chat!, plain);
      sent++;
    } catch {
      await db.update(p).set({ couponAlertLastId: x.cursor }).where(eq(p.id, x.id));
    }
  }
  return sent;
}
