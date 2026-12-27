"use client";

import { formatCLP, verdictText, type PriceCheckItem, type PriceVerdict } from "@rastreador/core";
import { ExternalLink, History, Loader2 } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";
import { checkRealOffers } from "@/app/actions";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const TONE: Record<PriceVerdict, string> = {
  low: "text-deal",
  near: "text-deal",
  repeat: "text-deal",
  above: "text-caution",
  unknown: "text-muted-foreground",
};

/** "¿Son ofertas reales?": compara el precio de hoy con el más bajo registrado. Solo consulta cuando la persona lo pide. */
export function RealOffers({ query }: { query: string }) {
  const [pending, start] = useTransition();
  const [state, setState] = useState<Awaited<ReturnType<typeof checkRealOffers>> | null>(null);
  const check = () => start(async () => setState(await checkRealOffers(query)));
  const items = state?.items;

  return (
    <section aria-labelledby="ofertas-reales" className="rounded-xl border bg-card p-4 shadow-soft sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 basis-60">
          <h2 id="ofertas-reales" className="font-medium">¿Son ofertas reales?</h2>
          <p className="text-sm text-muted-foreground">Compara el precio de hoy con el más bajo registrado en Falabella, Ripley, Paris, Hites, ABC, Jumbo y Lider.</p>
        </div>
        {!items && (
          <Button size="sm" variant="outline" onClick={check} disabled={pending}>
            {pending ? <Loader2 aria-hidden className="animate-spin" /> : <History aria-hidden />}
            {pending ? "Revisando…" : "Revisar historial"}
          </Button>
        )}
      </div>
      <div aria-live="polite">
        {state?.needsKey && (
          <p className="mt-3 text-sm">
            Falta tu clave gratis de Apify.{" "}
            <Link href="/configuracion#ias" className="font-medium text-brand underline-offset-4 hover:underline">
              Agregarla en Ajustes
            </Link>
          </p>
        )}
        {state?.error && <p className="mt-3 text-sm text-danger">{state.error}</p>}
        {items && !items.length && <p className="mt-3 text-sm text-muted-foreground">No hay historial de este producto en esas tiendas. Prueba con menos palabras (marca y modelo). Sirve sobre todo para tecnología y hogar; en belleza casi no hay datos.</p>}
        {!!items?.length && (
          <>
            <Rows items={items} />
            <p className="border-t pt-3 text-xs text-muted-foreground">El historial tiene días sin registrar: pudo haber un precio más bajo que no aparece.</p>
          </>
        )}
      </div>
    </section>
  );
}

function Rows({ items }: { items: PriceCheckItem[] }) {
  return (
    <ul className="mt-3 divide-y border-t">
      {items.map((i) => (
        <li key={i.url}>
          <a href={i.url} target="_blank" rel="noopener noreferrer" className="flex min-h-11 items-center gap-3 py-2.5 text-sm hover:text-brand">
            <span className="min-w-0 flex-1">
              <span className="font-medium">{i.store}</span>
              <span className="block truncate text-xs text-muted-foreground">{i.title}</span>
              <span className={cn("block text-xs font-medium", TONE[i.verdict])}>{verdictText(i)}</span>
            </span>
            <span className="text-right">
              <span className="tabular block font-semibold">{formatCLP(i.price)}</span>
              {i.withCard && <span className="block text-xs text-card-price">con tarjeta</span>}
              {i.before && <span className="tabular block text-xs text-muted-foreground line-through">{formatCLP(i.before)}</span>}
            </span>
            <ExternalLink aria-hidden className="size-4 shrink-0" />
          </a>
        </li>
      ))}
    </ul>
  );
}
