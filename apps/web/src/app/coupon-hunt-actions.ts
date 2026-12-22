"use server";

import { schema } from "@rastreador/db";
import { createHunt, HUNTS_PER_DAY, runWebHunt } from "@rastreador/db/coupon-hunt";
import { takeRateLimit } from "@rastreador/db/track";
import { eq } from "drizzle-orm";
import { after } from "next/server";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { getUser } from "@/lib/supabase/server";

export type HuntStartResult = { error: string } | undefined;

/**
 * Empieza una búsqueda profunda de cupones. La parte de internet corre después de responder (after), dentro del
 * tiempo que da Vercel; si se corta o la web no tiene una IA que busque, la termina el radar. La de Telegram
 * siempre la hace el radar con la cuenta dedicada.
 */
export async function startCouponHunt(_prev: HuntStartResult, form: FormData): Promise<HuntStartResult> {
  const user = await getUser();
  if (!user) redirect("/login?next=/cupones/buscar");
  const store = String(form.get("store") ?? "")
    .replace(/[<>{}"`\\]/g, "")
    .trim()
    .slice(0, 40);
  const extra = String(form.get("extra") ?? "")
    .replace(/[<>{}"`\\]/g, "")
    .trim()
    .slice(0, 60);
  if (!store && !extra) return { error: "Escribe una tienda (o un producto o categoría)." };

  const profile = await db().query.profiles.findFirst({ where: eq(schema.profiles.id, user.id), columns: { pauseAi: true } });
  if (profile?.pauseAi) return { error: "La IA está en pausa. Puedes reanudarla en Ajustes → Pausas." };
  if (!(await takeRateLimit(db(), `coupon-hunt:${user.id}`, HUNTS_PER_DAY, 86_400)))
    return { error: `Llegaste al máximo de ${HUNTS_PER_DAY} búsquedas por día (cada una gasta varias búsquedas del plan gratis de la IA).` };

  const id = await createHunt(db(), user.id, store, extra || undefined, { notify: true });
  after(() => runWebHunt(db(), id, { ifNoAi: "wait", budgetMs: 52_000 }).catch((err: Error) => console.error("[cupones]", err.message)));
  redirect(`/cupones/buscar?id=${id}`);
}
