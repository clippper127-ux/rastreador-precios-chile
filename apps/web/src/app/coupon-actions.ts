"use server";

import { BANK_NAMES, CARD_TIERS, CARD_TYPES, parseBin } from "@rastreador/core";
import { schema } from "@rastreador/db";
import { and, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { userCanSeeBin, userCanSeeCoupon } from "@/lib/coupons";
import { db } from "@/lib/db";
import { getUser } from "@/lib/supabase/server";
import { takeRateLimit } from "@/lib/track";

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

const FIELDS = {
  bank: (v: string) => BANK_NAMES.includes(v),
  type: (v: string) => Object.hasOwn(CARD_TYPES, v),
  tier: (v: string) => Object.hasOwn(CARD_TIERS, v),
};

/** Corrige el banco, el tipo (crédito, débito, prepago) o la categoría (Black, Gold…) de un BIN. "" = no se sabe. */
export async function setBinField(binId: number, field: "bank" | "type" | "tier", value: string): Promise<void> {
  const user = await getUser();
  if (!user) redirect("/login?next=/cupones/tarjetas");
  if (!Object.hasOwn(FIELDS, field) || (value !== "" && !FIELDS[field](value))) return;
  if (!Number.isSafeInteger(binId) || !(await userCanSeeBin(user.id, binId))) return;
  const v = value || null;
  await db()
    .update(schema.dealBins)
    .set(field === "bank" ? { bank: v } : field === "type" ? { cardType: v } : { cardTier: v })
    .where(eq(schema.dealBins.id, binId));
  revalidatePath("/cupones/tarjetas");
}

/** Agrega un BIN a mano. Solo 6 dígitos: con más, se rechaza sin guardar nada. */
export async function addBin(_prev: { error?: string; ok?: string } | null, form: FormData): Promise<{ error?: string; ok?: string }> {
  const user = await getUser();
  if (!user) redirect("/login?next=/cupones/tarjetas");
  const bin = parseBin(String(form.get("bin") ?? ""));
  if (!bin) return { error: "Escribe solo los 6 primeros dígitos, por ejemplo 4567 89." };
  const pick = (f: keyof typeof FIELDS) => {
    const v = String(form.get(f) ?? "");
    return v && FIELDS[f](v) ? v : null;
  };
  if (!(await takeRateLimit(db(), `add-bin:${user.id}`, 30, 3600))) return { error: "Agregaste muchos seguidos. Prueba en un rato." };
  const b = schema.dealBins;
  await db()
    .insert(b)
    .values({ bin, bank: pick("bank"), cardType: pick("type"), cardTier: pick("tier"), addedBy: [user.id] })
    .onConflictDoUpdate({
      target: [b.bin, b.storeKey],
      set: {
        addedBy: sql`(select array_agg(distinct x) from unnest(${b.addedBy} || excluded.added_by) x)`,
        bank: sql`coalesce(${b.bank}, excluded.bank)`,
        cardType: sql`coalesce(${b.cardType}, excluded.card_type)`,
        cardTier: sql`coalesce(${b.cardTier}, excluded.card_tier)`,
      },
    });
  revalidatePath("/cupones/tarjetas");
  return { ok: `Listo: ${bin.slice(0, 4)} ${bin.slice(4)} guardado.` };
}

/** Bancos de los que quieres aviso por Telegram ("*" = todos). Solo avisa de los que aparezcan desde ahora. */
export async function setBinAlerts(banks: string[]): Promise<void> {
  const user = await getUser();
  if (!user) redirect("/login?next=/cupones/tarjetas");
  const clean = Array.isArray(banks) ? (banks.includes("*") ? ["*"] : BANK_NAMES.filter((n) => banks.includes(n))) : [];
  await db()
    .update(schema.profiles)
    .set({ binBanks: clean, binAlertLastId: sql`greatest(${schema.profiles.binAlertLastId}, (select coalesce(max(id), 0) from deal_bins))` })
    .where(eq(schema.profiles.id, user.id));
  revalidatePath("/cupones/tarjetas");
}
