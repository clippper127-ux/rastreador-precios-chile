import { AI_PROVIDER_INFO, checkKey, providerFromKey, type LlmProvider } from "@rastreador/core";
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "./client";
import * as schema from "./schema";

/*
 * Claves de IA pegadas en Ajustes. La clave va cifrada en Supabase Vault (vault.secrets); aquí solo queda su id
 * y los últimos 4 caracteres. Solo el servidor (rol postgres) la descifra, al momento de llamar a la IA.
 * Nunca se devuelve la clave a la página.
 */

export interface AiKeyRow {
  id: string;
  provider: string;
  name: string;
  model: string | null;
  baseUrl: string | null;
  hint: string;
  position: number;
  lastOkAt: Date | null;
  lastError: string | null;
}

const nameOf = (provider: string, label?: string | null) =>
  provider === "custom" ? label || "IA propia" : (AI_PROVIDER_INFO.find((p) => p.id === provider)?.name ?? provider);

export async function listAiKeys(db: Database, userId: string): Promise<AiKeyRow[]> {
  const rows = await db.select().from(schema.aiKeys).where(eq(schema.aiKeys.userId, userId)).orderBy(schema.aiKeys.position, schema.aiKeys.createdAt);
  return rows.map((r) => ({
    id: r.id,
    provider: r.provider,
    name: nameOf(r.provider, r.label),
    model: r.model,
    baseUrl: r.baseUrl,
    hint: r.hint,
    position: r.position,
    lastOkAt: r.lastOkAt,
    lastError: r.lastError,
  }));
}

export interface SaveAiKeyInput {
  provider: string;
  key: string;
  model?: string;
  baseUrl?: string;
  label?: string;
}

/**
 * Guarda (o reemplaza) la clave de una IA: la prueba primero y solo la guarda si la IA la acepta.
 * Si el modelo ya no existe, se guarda con uno disponible en la cuenta.
 */
export async function saveAiKey(
  db: Database,
  userId: string,
  input: SaveAiKeyInput,
  fetchImpl: typeof fetch = fetch,
): Promise<{ error: string } | { ok: string }> {
  const key = input.key.trim();
  if (key.length < 8 || key.length > 400 || /\s/.test(key)) return { error: "Esa clave no parece válida: cópiala completa, sin espacios." };
  const p = providerFromKey({ ...input, key });
  if (typeof p === "string") return { error: p };
  const check = await checkKey(p, fetchImpl);
  if (!check.ok) return { error: `${check.error} No se guardó.` };

  const hint = `…${key.slice(-4)}`;
  const existing = await db.query.aiKeys.findFirst({ where: and(eq(schema.aiKeys.userId, userId), eq(schema.aiKeys.provider, input.provider)) });
  const saved = { ok: `Clave guardada y probada: ${p.name} respondió.${check.note ? ` ${check.note}` : ""}` };
  const fields = {
    // Se guarda el modelo solo si no es el de por defecto (así sigue el valor por defecto si después cambia).
    model: check.model !== (AI_PROVIDER_INFO.find((x) => x.id === input.provider)?.defaultModel ?? "") ? check.model : null,
    baseUrl: input.provider === "custom" ? input.baseUrl?.trim() || null : null,
    label: input.provider === "custom" ? input.label?.trim().slice(0, 40) || null : null,
    hint,
    lastOkAt: new Date(),
    lastError: null,
  };
  if (existing) {
    await db.execute(sql`select vault.update_secret(${existing.secretId}::uuid, ${key})`);
    await db.update(schema.aiKeys).set(fields).where(eq(schema.aiKeys.id, existing.id));
    return saved;
  }
  const [count] = (await db.execute(sql`select count(*)::int as n from ai_keys where user_id = ${userId}`)) as unknown as { n: number }[];
  if ((count?.n ?? 0) >= 8) return { error: "Ya tienes 8 IAs guardadas. Borra una para agregar otra." };
  const [created] = (await db.execute(
    sql`select vault.create_secret(${key}, ${`ai_key:${userId}:${input.provider}:${Date.now()}`}, 'Clave de IA pegada en Ajustes') as id`,
  )) as unknown as { id: string }[];
  await db.insert(schema.aiKeys).values({ userId, provider: input.provider, secretId: created!.id, position: count?.n ?? 0, ...fields });
  return saved;
}

export async function deleteAiKey(db: Database, userId: string, id: string): Promise<void> {
  const [row] = await db
    .delete(schema.aiKeys)
    .where(and(eq(schema.aiKeys.id, id), eq(schema.aiKeys.userId, userId)))
    .returning({ secretId: schema.aiKeys.secretId });
  if (row) await db.execute(sql`delete from vault.secrets where id = ${row.secretId}::uuid`);
}

/** Sube o baja una IA en el orden en que se prueban. */
export async function moveAiKey(db: Database, userId: string, id: string, dir: -1 | 1): Promise<void> {
  const rows = await listAiKeys(db, userId);
  const i = rows.findIndex((r) => r.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= rows.length) return;
  [rows[i], rows[j]] = [rows[j]!, rows[i]!];
  for (const [pos, r] of rows.entries()) await db.update(schema.aiKeys).set({ position: pos }).where(eq(schema.aiKeys.id, r.id));
}

/**
 * IAs guardadas en Ajustes, listas para usar (con la clave descifrada, solo en memoria del servidor).
 * Las de todas las personas con la IA activa (sin pausa en Ajustes).
 */
export async function storedAiProviders(db: Database): Promise<(LlmProvider & { keyId: string })[]> {
  // Tavily se guarda aquí, pero no es una IA: no se usa para resumir ni leer imágenes.
  return (await storedProviders(db)).filter((p) => p.kind !== "tavily" && p.kind !== "serpapi" && p.kind !== "apify");
}

/** Buscadores de internet guardados en Ajustes (Tavily). */
export async function storedSearchProviders(db: Database): Promise<(LlmProvider & { keyId: string })[]> {
  return (await storedProviders(db)).filter((p) => p.kind === "tavily");
}

/** Google Shopping para el buscador: solo la clave de la propia persona (su plan gratis es suyo). */
export const shoppingProvider = (db: Database, userId: string) => ownProvider(db, userId, "serpapi");
/** Historial de precios (Apify): también solo la clave propia. */
export const priceCheckProvider = (db: Database, userId: string) => ownProvider(db, userId, "apify");

async function ownProvider(db: Database, userId: string, kind: "serpapi" | "apify"): Promise<(LlmProvider & { keyId: string }) | undefined> {
  const [mine] = await db.select({ id: schema.aiKeys.id }).from(schema.aiKeys).where(and(eq(schema.aiKeys.userId, userId), eq(schema.aiKeys.provider, kind)));
  return mine && (await storedProviders(db)).find((p) => p.kind === kind && p.keyId === mine.id);
}

async function storedProviders(db: Database): Promise<(LlmProvider & { keyId: string })[]> {
  const rows = (await db.execute(sql`
    select k.id, k.provider, k.model, k.base_url, k.label, s.decrypted_secret as key
    from ai_keys k
    join vault.decrypted_secrets s on s.id = k.secret_id
    join profiles p on p.id = k.user_id
    where not p.pause_ai
    order by k.position, k.created_at
  `)) as unknown as { id: string; provider: string; model: string | null; base_url: string | null; label: string | null; key: string | null }[];
  const out: (LlmProvider & { keyId: string })[] = [];
  for (const r of rows) {
    if (!r.key) continue;
    const p = providerFromKey({ provider: r.provider, key: r.key, model: r.model, baseUrl: r.base_url, label: r.label });
    if (typeof p !== "string") out.push({ ...p, keyId: r.id });
  }
  return out;
}

/** Deja anotado si la última llamada funcionó (para mostrarlo en Ajustes). */
export async function markAiKey(db: Database, keyId: string, error: string | null): Promise<void> {
  await db
    .update(schema.aiKeys)
    .set(error ? { lastError: error.slice(0, 200) } : { lastOkAt: new Date(), lastError: null })
    .where(eq(schema.aiKeys.id, keyId))
    .catch(() => {});
}
