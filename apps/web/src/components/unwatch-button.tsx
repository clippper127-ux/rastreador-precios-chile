"use client";

import { Loader2, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, useTransition } from "react";
import { unwatchHere } from "@/app/actions";
import { Button } from "@/components/ui/button";

/** "Dejar de seguir" al pie de la tarjeta. Pregunta una vez ahí mismo: también se borra el precio objetivo. */
export function UnwatchButton({ productId, name }: { productId: string; name: string }) {
  const [asking, setAsking] = useState(false);
  const [failed, setFailed] = useState(false);
  const [busy, start] = useTransition();
  const first = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const was = useRef(false);

  // El foco sigue a la pregunta y vuelve al botón al cancelar.
  useEffect(() => {
    if (asking) cancel.current?.focus();
    else if (was.current) first.current?.focus();
    was.current = asking;
  }, [asking]);

  if (!asking)
    return (
      <Button ref={first} type="button" variant="ghost" onClick={() => setAsking(true)} aria-label={`Dejar de seguir ${name}`} className="h-11 w-full text-muted-foreground hover:text-danger">
        <Trash2 aria-hidden />
        Dejar de seguir
      </Button>
    );

  const remove = () =>
    start(async () => {
      setFailed(false);
      try {
        await unwatchHere(productId);
        // La tarjeta desaparece: el foco pasa al título de la página.
        const h1 = document.querySelector<HTMLElement>("main h1");
        h1?.setAttribute("tabindex", "-1");
        h1?.focus();
      } catch {
        setFailed(true);
      }
    });

  return (
    <div role="group" aria-label={`Dejar de seguir ${name}`} onKeyDown={(e) => e.key === "Escape" && !busy && setAsking(false)} className="flex flex-col gap-2 py-2">
      <p className="text-sm" role={failed ? "alert" : undefined}>
        {failed ? "No se pudo quitar. Prueba de nuevo." : "Se borra de tu lista, con su precio objetivo."}
      </p>
      <div className="flex gap-2">
        <Button ref={cancel} type="button" variant="outline" disabled={busy} onClick={() => setAsking(false)} className="h-11 flex-1 px-3">
          Cancelar
        </Button>
        <Button type="button" variant="destructive" disabled={busy} onClick={remove} className="h-11 flex-1 px-3">
          {busy && <Loader2 aria-hidden className="animate-spin" />}
          {busy ? "Quitando…" : "Sí, quitar"}
        </Button>
      </div>
    </div>
  );
}
