"use server";

import { deleteAiKey, moveAiKey, saveAiKey } from "@rastreador/db/ai-keys";
import { AI_PROVIDER_INFO } from "@rastreador/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { getUser } from "@/lib/supabase/server";
import { takeRateLimit } from "@/lib/track";

/*
 * Claves de IA pegadas en Ajustes. La clave se prueba, se cifra en Supabase Vault y nunca vuelve a la página.
 */

async function userOrLogin() {
  const user = await getUser();
  if (!user) redirect("/login?next=/configuracion");
  return user;
}

const str = (v: FormDataEntryValue | null, max = 400) => (typeof v === "string" ? v.trim().slice(0, max) : "");

type SaveResult = { ok?: string; error?: string } | undefined;

export async function saveAiKeyAction(_prev: SaveResult, form: FormData): Promise<SaveResult> {
  const user = await userOrLogin();
  const provider = str(form.get("provider"), 20);
  if (!AI_PROVIDER_INFO.some((p) => p.id === provider)) return { error: "Elige una IA." };
  // Cada intento llama a la IA para probar la clave: máx. 10 por hora.
  if (!(await takeRateLimit(db(), `ai-key:${user.id}`, 10, 3600))) return { error: "Demasiados intentos. Prueba en una hora." };
  let result: { error: string } | { ok: string };
  try {
    result = await saveAiKey(db(), user.id, {
      provider,
      key: str(form.get("key")),
      model: str(form.get("model"), 120) || undefined,
      baseUrl: str(form.get("baseUrl"), 300) || undefined,
      label: str(form.get("label"), 40) || undefined,
    });
  } catch (err) {
    // Error de la base o de la bóveda cifrada: se registra (sin la clave) y se muestra algo entendible.
    console.error("[ai-keys] no se pudo guardar:", (err as Error).message);
    return { error: `No se pudo guardar la clave en la bóveda cifrada (${(err as Error).message.slice(0, 120)}).` };
  }
  if ("error" in result) return result;
  revalidatePath("/configuracion");
  revalidatePath("/radar");
  return result;
}

export async function deleteAiKeyAction(id: string) {
  const user = await userOrLogin();
  await deleteAiKey(db(), user.id, id);
  revalidatePath("/configuracion");
  revalidatePath("/radar");
}

export async function moveAiKeyAction(id: string, dir: -1 | 1) {
  const user = await userOrLogin();
  await moveAiKey(db(), user.id, id, dir === -1 ? -1 : 1);
  revalidatePath("/configuracion");
  revalidatePath("/radar");
}
