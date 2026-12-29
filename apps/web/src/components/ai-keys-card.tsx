"use client";

import { AI_PROVIDER_INFO, explainError } from "@rastreador/core";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ExternalLink,
  KeyRound,
  Loader2,
  Sparkles,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { useActionState, useState, useTransition } from "react";
import { deleteAiKeyAction, moveAiKeyAction, saveAiKeyAction } from "@/app/ai-key-actions";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface AiKeyView {
  id: string;
  provider: string;
  name: string;
  model: string | null;
  hint: string;
  lastOkAt: string | null;
  lastError: string | null;
}

const ago = (iso: string) => {
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (min < 60) return min <= 1 ? "recién" : `hace ${min} min`;
  const h = Math.round(min / 60);
  return h < 48 ? `hace ${h} h` : `hace ${Math.round(h / 24)} días`;
};

/** Ajustes → IAs: pegar la clave de una IA gratis para leer y resumir los chats del Radar. */
export function AiKeysCard({ keys, paused }: { keys: AiKeyView[]; paused: boolean }) {
  const [provider, setProvider] = useState<string>(
    AI_PROVIDER_INFO.find((p) => !keys.some((k) => k.provider === p.id))?.id ?? "groq",
  );
  const [state, save, saving] = useActionState(saveAiKeyAction, undefined);
  const [pending, start] = useTransition();
  const info = AI_PROVIDER_INFO.find((p) => p.id === provider)!;
  const replacing = keys.some((k) => k.provider === provider);

  return (
    <Card id="ias" className="scroll-mt-20 lg:col-span-2">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Sparkles aria-hidden className="text-brand size-4" />
          IAs para leer los chats
        </CardTitle>
        <CardDescription>
          Resumen de lo que se habla en tus grupos del Radar. Usa IAs con plan gratis: se prueban en este
          orden y, si una falla o llega a su límite gratis, sigue la siguiente. La clave se guarda cifrada y
          no se vuelve a mostrar.
          {paused && " Ahora la IA está en pausa (Pausas, más arriba)."}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {keys.length > 0 && (
          <ol className="flex flex-col gap-2">
            {keys.map((k, i) => (
              <li key={k.id} className="bg-muted/60 flex flex-wrap items-center gap-3 rounded-xl px-4 py-3">
                <span
                  className="bg-background grid size-6 place-items-center rounded-full text-xs font-semibold"
                  aria-hidden
                >
                  {i + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="font-medium">
                    {k.name} <span className="text-muted-foreground font-mono text-xs">clave {k.hint}</span>
                  </p>
                  <p className="text-muted-foreground text-xs">
                    {k.model ? `Modelo ${k.model} · ` : ""}
                    {k.lastError ? (
                      <span className="text-caution inline-flex items-center gap-1">
                        <TriangleAlert aria-hidden className="size-3" /> {explainError(k.lastError, "key").what} {explainError(k.lastError, "key").todo}
                      </span>
                    ) : k.lastOkAt ? (
                      <span className="text-deal inline-flex items-center gap-1">
                        <Check aria-hidden className="size-3" /> Respondió {ago(k.lastOkAt)}
                      </span>
                    ) : null}
                  </p>
                </div>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`Subir ${k.name}`}
                    disabled={pending || i === 0}
                    onClick={() => start(() => moveAiKeyAction(k.id, -1))}
                  >
                    <ArrowUp aria-hidden />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`Bajar ${k.name}`}
                    disabled={pending || i === keys.length - 1}
                    onClick={() => start(() => moveAiKeyAction(k.id, 1))}
                  >
                    <ArrowDown aria-hidden />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="text-danger"
                    aria-label={`Borrar la clave de ${k.name}`}
                    disabled={pending}
                    onClick={() => {
                      if (
                        confirm(
                          `¿Borrar la clave de ${k.name}? Se elimina de la bóveda cifrada y no se puede recuperar.`,
                        )
                      ) {
                        start(() => deleteAiKeyAction(k.id));
                      }
                    }}
                  >
                    <Trash2 aria-hidden />
                  </Button>
                </div>
              </li>
            ))}
          </ol>
        )}

        <form action={save} className="flex flex-col gap-3 rounded-xl border p-4">
          <p className="font-medium">
            {keys.length ? "Agregar otra IA o cambiar una clave" : "Agrega tu primera IA"}
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-2">
              <Label htmlFor="ai-provider">IA</Label>
              <select
                id="ai-provider"
                name="provider"
                value={provider}
                onChange={(e) => setProvider(e.target.value)}
                className="bg-background focus-visible:outline-ring h-10 rounded-xl border px-3 text-sm focus-visible:outline-2"
              >
                {AI_PROVIDER_INFO.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {keys.some((k) => k.provider === p.id) ? " (ya guardada)" : ""}
                  </option>
                ))}
              </select>
              {info.keyUrl && (
                <a
                  href={info.keyUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-brand inline-flex items-center gap-1 text-sm underline-offset-4 hover:underline"
                >
                  Saca tu clave gratis en {new URL(info.keyUrl).hostname}
                  <ExternalLink aria-hidden className="size-3.5" />
                </a>
              )}
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="ai-key">Clave (API key)</Label>
              <Input
                id="ai-key"
                name="key"
                type="password"
                autoComplete="off"
                spellCheck={false}
                required
                minLength={8}
              />
              {replacing && (
                <p className="text-muted-foreground text-xs">
                  Reemplaza la clave que ya tienes guardada de esta IA.
                </p>
              )}
            </div>
            {provider === "custom" && (
              <>
                <div className="flex flex-col gap-2">
                  <Label htmlFor="ai-url">URL (compatible con OpenAI, termina en /v1)</Label>
                  <Input id="ai-url" name="baseUrl" type="url" placeholder="https://…/v1" required />
                </div>
                <div className="flex flex-col gap-2">
                  <Label htmlFor="ai-label">Nombre para mostrar</Label>
                  <Input id="ai-label" name="label" maxLength={40} placeholder="Mi IA" />
                </div>
              </>
            )}
            <div className="flex flex-col gap-2 sm:col-span-2">
              <Label htmlFor="ai-model">Modelo {provider === "custom" ? "" : "(opcional)"}</Label>
              <Input
                id="ai-model"
                name="model"
                key={provider}
                required={provider === "custom"}
                placeholder={info.defaultModel || "nombre-del-modelo"}
                aria-describedby="ai-model-help"
              />
              <p id="ai-model-help" className="text-muted-foreground text-xs">
                {provider === "tavily"
                  ? 'Tavily no es una IA: es el buscador que usa Cupones → Buscador profundo. "basic" gasta 1 de tus 1.000 búsquedas gratis del mes; "advanced", 2.'
                  : provider === "serpapi"
                    ? "No es una IA: trae precios de Google Shopping al buscador de productos. Cada búsqueda nueva gasta 1 de tu plan gratis del mes. Déjalo vacío."
                  : provider === "apify"
                    ? "No es una IA: suma Falabella, Ripley, Paris, Lider, Hites, ABC y Jumbo al buscador, con su precio más bajo registrado. Cada búsqueda nueva gasta hasta US$0,08 de los US$5 gratis del mes; al llegar ahí la app se detiene. Déjalo vacío."
                  : provider === "openrouter"
                    ? 'Solo modelos gratis (terminan en ":free"), así nunca te cobran.'
                    : info.defaultModel
                      ? `Si lo dejas vacío se usa ${info.defaultModel}.`
                      : "El nombre exacto que indica tu proveedor."}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" disabled={saving}>
              {saving ? <Loader2 aria-hidden className="animate-spin" /> : <KeyRound aria-hidden />}
              {saving ? "Probando la clave…" : "Probar y guardar"}
            </Button>
            {state?.ok && (
              <p role="status" className="text-deal flex items-center gap-1 text-sm">
                <Check aria-hidden className="size-4" /> {state.ok}
              </p>
            )}
            {state?.error && (
              <p role="alert" className="text-danger text-sm">
                {state.error}
              </p>
            )}
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
