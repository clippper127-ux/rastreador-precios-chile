"use server";

import { CARD_TIERS, CARD_TYPES } from "@rastreador/core";
import { schema } from "@rastreador/db";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { userCanSeeBin, userCanSeeCoupon } from "@/lib/coupons";
import { db } from "@/lib/db";
import { getUser } from "@/lib/supabase/server";

/** Marca un cupón como "ya no funciona" (o lo vuelve a dejar disponible). Lo ven todos los que siguen ese grupo. */
export async function setCouponAvailable(couponId: number, available: boolean): Promise<void> {
  const user = await getUser();
  if (!user) redirect("/login?next=/cupones");
  if (!Number.isSafeInteger(couponId) || !(await userCanSeeCoupon(user.id, couponId))) return;
  await db()
    .update(schema.dealCoupons)
    .set(available ? { expiredAt: null, expiredReason: null } : { expiredAt: new Date(), expiredReason: "usuario" })
    .where(eq(schema.dealCoupons.id, couponId));
  revalidatePath("/cupones");
}

/** "Me funcionó" / "No me funcionó" (null = quitar mi respuesta). */
export async function voteBin(binId: number, works: boolean | null): Promise<void> {
  const user = await getUser();
  if (!user) redirect("/login?next=/cupones/tarjetas");
  if (!Number.isSafeInteger(binId) || !(works === null || typeof works === "boolean") || !(await userCanSeeBin(user.id, binId))) return;
  const v = schema.dealBinVotes;
  if (works === null) await db().delete(v).where(and(eq(v.binId, binId), eq(v.userId, user.id)));
  else
    await db()
      .insert(v)
      .values({ binId, userId: user.id, works })
      .onConflictDoUpdate({ target: [v.binId, v.userId], set: { works, updatedAt: new Date() } });
  revalidatePath("/cupones/tarjetas");
}

/** Corrige el tipo (crédito, débito, prepago) o la categoría (Black, Gold…) de un BIN. "" = no se sabe. */
export async function setBinCategory(binId: number, field: "type" | "tier", value: string): Promise<void> {
  const user = await getUser();
  if (!user) redirect("/login?next=/cupones/tarjetas");
  if (field !== "type" && field !== "tier") return;
  if (value !== "" && !Object.hasOwn(field === "type" ? CARD_TYPES : CARD_TIERS, value)) return;
  if (!Number.isSafeInteger(binId) || !(await userCanSeeBin(user.id, binId))) return;
  await db()
    .update(schema.dealBins)
    .set(field === "type" ? { cardType: value || null } : { cardTier: value || null })
    .where(eq(schema.dealBins.id, binId));
  revalidatePath("/cupones/tarjetas");
}
