"use client";

import { Loader2, Store } from "lucide-react";
import { useState, useTransition } from "react";
import { addSite } from "@/app/actions";
import { Button } from "@/components/ui/button";

/**
 * El link es de una tienda que la app no conoce: se ofrece agregarla. Al tocar, el servidor prueba la página
 * (robots.txt, precio en formato estándar) y, si funciona, crea la tienda y sigue el producto.
 */
export function AddSitePrompt({ url, className }: { url: string; className?: string }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  let host = url;
  try {
    host = new URL(url).hostname.replace(/^www\./, "");
  } catch {
    /* se muestra el link tal cual */
  }
  return (
    <div role="status" className={`flex flex-col gap-2 rounded-xl border bg-muted/60 p-3 text-left text-sm ${className ?? ""}`}>
      <p>
        <span className="font-medium">{host}</span> todavía no está en la app. Puedes agregarla tú: revisamos si su página
        publica el precio y, si funciona, la seguimos como las demás.
      </p>
      <Button
        type="button"
        size="sm"
        className="self-start"
        disabled={pending}
        onClick={() =>
          start(async () => {
            setError(null);
            const r = await addSite(url);
            if (r?.error) setError(r.error);
          })
        }
      >
        {pending ? <Loader2 aria-hidden className="animate-spin" /> : <Store aria-hidden />}
        {pending ? "Probando la página…" : "Agregar este sitio"}
      </Button>
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
