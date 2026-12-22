"use client";

import { BANK_NAMES, CARD_TIERS, CARD_TYPES } from "@rastreador/core";
import { BellRing, Loader2, Plus } from "lucide-react";
import Link from "next/link";
import { useActionState, useOptimistic, useTransition } from "react";
import { addBin, setBinAlerts } from "@/app/coupon-actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

const selectClass = "h-11 w-full rounded-full border bg-background px-3 text-base sm:text-sm";

/** Agregar un BIN que viste fuera de tus grupos. */
export function AddBinForm() {
  const [state, action, pending] = useActionState(addBin, null);
  return (
    <details className="rounded-xl border bg-card p-4 shadow-soft">
      <summary className="flex cursor-pointer items-center gap-1.5 text-sm font-medium">
        <Plus aria-hidden className="size-4" />
        Agregar un BIN a mano
      </summary>
      <form action={action} className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          6 primeros dígitos
          <Input name="bin" inputMode="numeric" autoComplete="off" maxLength={7} required placeholder="Ej: 4567 89" className="font-mono tracking-wider" />
        </label>
        <Pick name="bank" label="Banco" options={BANK_NAMES.map((n) => [n, n])} />
        <Pick name="type" label="Tipo" options={Object.entries(CARD_TYPES)} />
        <Pick name="tier" label="Categoría" options={Object.entries(CARD_TIERS)} />
        <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
          <Button type="submit" disabled={pending}>
            {pending && <Loader2 aria-hidden className="animate-spin" />}
            Guardar
          </Button>
          {state?.error && (
            <p role="alert" className="text-sm text-danger">
              {state.error}
            </p>
          )}
          {state?.ok && (
            <p role="status" className="text-sm text-deal">
              {state.ok}
            </p>
          )}
        </div>
      </form>
    </details>
  );
}

function Pick({ name, label, options }: { name: string; label: string; options: [string, string][] }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      {label}
      <select name={name} defaultValue="" className={selectClass}>
        <option value="">No sé</option>
        {options.map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Avisos por Telegram de BIN nuevos, solo de los bancos elegidos. */
export function BinAlerts({ banks, telegram }: { banks: string[]; telegram: boolean }) {
  const [pending, start] = useTransition();
  const [now, setNow] = useOptimistic(banks);
  const all = now.includes("*");
  const save = (next: string[]) =>
    start(async () => {
      setNow(next);
      await setBinAlerts(next);
    });
  return (
    <details className="rounded-xl border bg-card p-4 shadow-soft">
      <summary className="flex cursor-pointer items-center gap-1.5 text-sm font-medium">
        <BellRing aria-hidden className="size-4" />
        Avisarme de BIN nuevos: {all ? "todos" : now.length ? now.join(", ") : "apagado"}
        {pending && <Loader2 aria-label="Guardando" className="size-4 animate-spin text-muted-foreground" />}
      </summary>
      {telegram ? (
        <div role="group" aria-label="Bancos" className="mt-3 flex flex-wrap gap-1.5">
          {["*", ...BANK_NAMES].map((n) => {
            const on = n === "*" ? all : !all && now.includes(n);
            return (
              <button
                key={n}
                type="button"
                aria-pressed={on}
                onClick={() => save(n === "*" ? (all ? [] : ["*"]) : on ? now.filter((x) => x !== n) : [...now.filter((x) => x !== "*"), n])}
                className={cn("h-9 rounded-full border px-3 text-sm transition-colors", on ? "border-brand bg-brand/10 text-brand" : "text-muted-foreground hover:text-foreground")}
              >
                {n === "*" ? "Todos" : n}
              </button>
            );
          })}
          <p className="basis-full text-xs text-muted-foreground">Llegan por Telegram, en un solo mensaje por revisión. Solo los que aparezcan desde ahora.</p>
        </div>
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">
          Primero conecta tu Telegram en{" "}
          <Link href="/configuracion" className="text-brand underline-offset-4 hover:underline">
            Ajustes
          </Link>
          .
        </p>
      )}
    </details>
  );
}
