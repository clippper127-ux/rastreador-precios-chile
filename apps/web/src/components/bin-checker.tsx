"use client";

import { binMatches } from "@rastreador/core";
import { CreditCard, ExternalLink, ShieldCheck } from "lucide-react";
import { useId, useState } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export interface BinItem {
  bin: string;
  bank?: string | null;
  store?: string | null;
  benefit?: string | null;
  /** Fecha para mostrar ("19 dic"). */
  seen?: string;
  channel?: string;
  url?: string | null;
}

/**
 * BIN que publicaron los grupos + "¿tu tarjeta aplica?". Lo que escribes se compara AQUÍ, en tu navegador:
 * no se envía ni se guarda en ningún lado. Solo se aceptan hasta 6 dígitos.
 */
export function BinChecker({ items, title = "BIN de descuentos bancarios" }: { items: BinItem[]; title?: string }) {
  const id = useId();
  const [typed, setTyped] = useState("");
  const digits = typed.replace(/\D/g, "").slice(0, 6);
  const checking = digits.length >= 4;
  const hits = checking ? items.filter((i) => binMatches(i.bin, digits)) : [];
  const shown = checking ? hits : items;

  return (
    <section aria-labelledby={`${id}-t`} className="flex flex-col gap-3 rounded-2xl border bg-card p-4 shadow-soft">
      <div>
        <h3 id={`${id}-t`} className="flex items-center gap-1.5 font-medium">
          <CreditCard aria-hidden className="size-4" />
          {title} <span className="text-muted-foreground">({items.length})</span>
        </h3>
        <p className="text-xs text-muted-foreground">
          Los 6 primeros dígitos que publican los grupos para decir qué tarjetas aplican a un descuento. Identifican al banco y al tipo de tarjeta, no a la persona.
        </p>
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-in`} className="text-sm font-medium">
          ¿Tu tarjeta aplica? Escribe sus primeros 6 dígitos
        </label>
        <Input
          id={`${id}-in`}
          inputMode="numeric"
          autoComplete="off"
          maxLength={7}
          placeholder="Ej: 4567 89"
          value={typed}
          onChange={(e) => setTyped(e.target.value.replace(/[^\d ]/g, "").slice(0, 7))}
          className="max-w-48 font-mono tracking-wider"
        />
        <p className="flex items-center gap-1 text-xs text-muted-foreground">
          <ShieldCheck aria-hidden className="size-3.5" />
          Se compara solo en tu navegador: no se envía ni se guarda. Nunca escribas el número completo.
        </p>
      </div>
      {checking && (
        <p role="status" className={cn("text-sm font-medium", hits.length ? "text-deal" : "text-muted-foreground")}>
          {hits.length ? `Tu tarjeta aparece en ${hits.length} ${hits.length === 1 ? "descuento" : "descuentos"}.` : "Tu tarjeta no aparece en los BIN publicados."}
        </p>
      )}
      {shown.length > 0 && (
        <ul className="flex flex-col divide-y text-sm">
          {shown.slice(0, 40).map((i) => (
            <li key={`${i.bin}|${i.store ?? ""}`} className="flex flex-col gap-0.5 py-2 sm:flex-row sm:items-baseline sm:gap-3">
              <span className="font-mono font-semibold tracking-wider">
                {i.bin.slice(0, 4)} {i.bin.slice(4)}
              </span>
              <span className="min-w-0 flex-1">
                <span className="font-medium">{i.bank ?? "Banco no indicado"}</span>
                {i.store && <span className="text-muted-foreground"> · en {i.store}</span>}
                {i.benefit && <span className="block text-xs text-muted-foreground">{i.benefit}</span>}
              </span>
              <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                {i.channel && <span className="max-w-40 truncate">{i.channel}</span>}
                {i.seen && <span>{i.seen}</span>}
                {i.url && (
                  <a href={i.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 hover:text-foreground">
                    Ver <ExternalLink aria-hidden className="size-3" />
                  </a>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
