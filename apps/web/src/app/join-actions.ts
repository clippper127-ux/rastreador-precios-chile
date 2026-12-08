"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { getUser } from "@/lib/supabase/server";
import { joinProductsByHand, splitListing } from "@/lib/track";

/*
 * Unir dos tarjetas que son el mismo producto, o separar una tienda que quedó en la tarjeta equivocada.
 * Las funciones de la base verifican que las tarjetas sean del usuario.
 */

const UUID = /^[0-9a-f-]{36}$/i;

export type JoinResult = { error: string } | undefined;

export async function joinProductsAction(currentId: string, _prev: JoinResult, form: FormData): Promise<JoinResult> {
  const user = await getUser();
  if (!user) redirect(`/login?next=/producto/${currentId}`);
  const otherId = String(form.get("other") ?? "");
  if (!UUID.test(currentId) || !UUID.test(otherId)) return { error: "Elige la tarjeta que quieres unir." };
  const r = await joinProductsByHand(db(), user.id, currentId, otherId);
  if ("error" in r) return r;
  revalidatePath("/seguimientos");
  revalidatePath("/listas");
  redirect(`/producto/${r.productId}?unida=1`);
}

export async function splitListingAction(productId: string, listingId: string): Promise<JoinResult> {
  const user = await getUser();
  if (!user) redirect(`/login?next=/producto/${productId}`);
  if (!UUID.test(productId) || !UUID.test(listingId)) return { error: "Tienda no válida." };
  const r = await splitListing(db(), user.id, productId, listingId);
  if ("error" in r) return r;
  revalidatePath("/seguimientos");
  revalidatePath(`/producto/${productId}`);
  redirect(`/producto/${r.productId}?separada=1`);
}
