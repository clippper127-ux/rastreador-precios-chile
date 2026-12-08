"use client";

import { Combine, Loader2, Unlink } from "lucide-react";
import { useActionState, useState, useTransition } from "react";
import { joinProductsAction, splitListingAction, type JoinResult } from "@/app/join-actions";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";

export interface JoinCandidate {
  id: string;
  name: string;
  stores: string;
  similar: boolean;
}

/** "¿Es el mismo producto que otra tarjeta?": une otra tarjeta dentro de esta (con sus tiendas, historial y alertas). */
export function JoinProductForm({ productId, productName, candidates }: { productId: string; productName: string; candidates: JoinCandidate[] }) {
  const [state, action, pending] = useActionState<JoinResult, FormData>(joinProductsAction.bind(null, productId), undefined);
  const [other, setOther] = useState("");
  const similar = candidates.filter((c) => c.similar);
  const rest = candidates.filter((c) => !c.similar);
  const chosen = candidates.find((c) => c.id === other);

  return (
    <form
      action={action}
      onSubmit={(e) => {
        if (!chosen || !confirm(`¿Unir "${chosen.name}" con "${productName}"?\n\nSus tiendas pasan a esta tarjeta, con su historial y alertas. Si te equivocas, puedes separar cada tienda después.`))
          e.preventDefault();
      }}
      className="flex flex-col gap-3"
    >
      <div className="flex flex-col gap-2">
        <Label htmlFor="join-other">¿Tienes este mismo producto en otra tarjeta?</Label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <select
            id="join-other"
            name="other"
            required
            value={other}
            onChange={(e) => setOther(e.target.value)}
            className="h-10 min-w-0 flex-1 rounded-xl border bg-background px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring"
          >
            <option value="">Elige la tarjeta…</option>
            {similar.length > 0 && (
              <optgroup label="Parecidas">
                {similar.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.stores})
                  </option>
                ))}
              </optgroup>
            )}
            {rest.length > 0 && (
              <optgroup label={similar.length ? "Otras" : "Tus tarjetas"}>
                {rest.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.stores})
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          <Button type="submit" variant="outline" disabled={pending || !other}>
            {pending ? <Loader2 aria-hidden className="animate-spin" /> : <Combine aria-hidden />}
            Unir tarjetas
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">Sus tiendas pasan a esta tarjeta y se juntan los precios, el historial y las alertas.</p>
      </div>
      {state?.error && (
        <p role="alert" className="text-sm text-danger">
          {state.error}
        </p>
      )}
    </form>
  );
}

/** Separar una tienda que quedó en la tarjeta equivocada: pasa a una tarjeta propia. */
export function SplitListingButton({ productId, listingId, storeName }: { productId: string; listingId: string; storeName: string }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-7 px-2 text-xs font-normal text-muted-foreground hover:text-foreground"
        aria-label={`${storeName} no es el mismo producto: separar de esta tarjeta`}
        disabled={pending}
        onClick={() => {
          if (!confirm(`¿Separar ${storeName} de esta tarjeta?\n\nPasa a una tarjeta propia, con su historial y alertas. Úsalo si no es el mismo producto.`)) return;
          start(async () => {
            const r = await splitListingAction(productId, listingId);
            if (r?.error) setError(r.error);
          });
        }}
      >
        {pending ? <Loader2 aria-hidden className="animate-spin" /> : <Unlink aria-hidden />}
        Separar de esta tarjeta
      </Button>
      {error && (
        <span role="alert" className="text-xs text-danger">
          {error}
        </span>
      )}
    </span>
  );
}
