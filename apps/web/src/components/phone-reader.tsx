"use client";

import { bestPriceNoCard, formatCLP, phoneBookmark, readPhonePage, type PhoneReading } from "@rastreador/core";
import { Check, Copy, Loader2, Plus } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { addSite, followFromPhone } from "@/app/actions";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { copyText } from "@/lib/copy";
import { savePhoneFinds } from "@/lib/phone-finds";

/** Recibe lo que leyó el marcador (viene después de "#") y, sin nada que leer, explica cómo instalarlo. */
export function PhoneReader({ appUrl }: { appUrl: string }) {
  const [reading, setReading] = useState<PhoneReading | null>(null);
  const [saved, setSaved] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    const load = () => {
      if (location.hash.length < 2) return;
      const r = readPhonePage(location.hash);
      // Fuera de la dirección: que no quede en el historial ni se comparta sin querer.
      history.replaceState(null, "", location.pathname);
      if (r?.kind === "pharmacy") setSaved(savePhoneFinds(r.id, r.results));
      setReading(r);
    };
    load();
    window.addEventListener("hashchange", load);
    return () => window.removeEventListener("hashchange", load);
  }, []);

  const run = (work: () => Promise<{ error?: string } | undefined | void>) =>
    start(async () => {
      setError(null);
      const r = await work();
      if (r?.error) setError(r.error);
    });

  return (
    <>
      {reading && (
        <Card aria-live="polite">
          {reading.kind === "pharmacy" && (
            <>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Check aria-hidden className="size-5 text-deal" />
                  {reading.results.length === 1 ? "1 precio leído" : `${reading.results.length} precios leídos`} en {reading.name}
                </CardTitle>
                <CardDescription>
                  {saved ? "Ya están en tu comparación por 2 horas. Solo se guardan en este celular." : "Tu navegador no dejó guardarlos. Prueba fuera de la navegación privada."}
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <ul className="flex flex-col divide-y text-sm">
                  {reading.results.slice(0, 6).map((r) => (
                    <li key={r.url} className="flex justify-between gap-3 py-2">
                      <span className="min-w-0 [overflow-wrap:anywhere]">{r.title}</span>
                      <span className="tabular shrink-0 font-semibold">{formatCLP(bestPriceNoCard(r) ?? r.priceCard)}</span>
                    </li>
                  ))}
                </ul>
                <Button asChild className="self-start">
                  <Link href="/remedios">Ir a comparar</Link>
                </Button>
              </CardContent>
            </>
          )}
          {reading.kind === "product" && (
            <>
              <CardHeader>
                <CardTitle className="[overflow-wrap:anywhere]">{reading.capture.title}</CardTitle>
                <CardDescription>{reading.storeName}</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <p className="tabular text-2xl font-semibold">{formatCLP(bestPriceNoCard(reading.capture) ?? reading.capture.priceCard)}</p>
                {reading.capture.priceCard != null && <p className="text-sm text-card-price">{formatCLP(reading.capture.priceCard)} con {reading.capture.cardName ?? "tarjeta"}</p>}
                {reading.capture.stockStatus === "out_of_stock" && <p className="text-sm text-caution">La página dice que está agotado.</p>}
                <Button className="self-start" disabled={pending} onClick={() => run(() => followFromPhone(reading.capture))}>
                  {pending ? <Loader2 aria-hidden className="animate-spin" /> : <Plus aria-hidden />}
                  Seguir y guardar este precio
                </Button>
              </CardContent>
            </>
          )}
          {reading.kind === "site" && (
            <>
              <CardHeader>
                <CardTitle>Esta tienda todavía no está en la app</CardTitle>
                <CardDescription className="[overflow-wrap:anywhere]">{new URL(reading.url).hostname}</CardDescription>
              </CardHeader>
              <CardContent>
                <Button disabled={pending} onClick={() => run(() => addSite(reading.url))}>
                  {pending ? <Loader2 aria-hidden className="animate-spin" /> : <Plus aria-hidden />}
                  Probar y agregarla
                </Button>
              </CardContent>
            </>
          )}
          {reading.kind === "empty" && (
            <CardHeader>
              <CardTitle>No encontré precios en esa página</CardTitle>
              <CardDescription>
                {reading.name ? `En ${reading.name}, abre` : "Abre"} la página del producto, espera a que cargue el precio y toca el botón otra vez.
              </CardDescription>
            </CardHeader>
          )}
          {error && (
            <p role="alert" className="px-6 pb-6 text-sm text-danger">
              {error}
            </p>
          )}
        </Card>
      )}
      <Install appUrl={appUrl} />
    </>
  );
}

function Install({ appUrl }: { appUrl: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const code = phoneBookmark(appUrl);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Instalar el botón en el iPhone</CardTitle>
        <CardDescription>Se hace una vez, en Safari. Es un marcador: no instala nada y no lleva ninguna clave.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 text-sm">
        <ol className="flex list-decimal flex-col gap-3 pl-5">
          <li>
            <span className="flex flex-wrap items-center gap-2">
              Copia el código del botón.
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={async () => {
                  setState((await copyText(code)) ? "copied" : "failed");
                  setTimeout(() => setState("idle"), 3000);
                }}
              >
                {state === "copied" ? <Check aria-hidden /> : <Copy aria-hidden />}
                {state === "copied" ? "Copiado" : "Copiar código"}
              </Button>
            </span>
            {state === "failed" && (
              <textarea readOnly value={code} aria-label="Código del botón" rows={3} onFocus={(e) => e.currentTarget.select()} className="mt-2 w-full rounded-lg border bg-card p-2 font-mono text-base" />
            )}
          </li>
          <li>
            En Safari toca <strong>Compartir</strong> y <strong>Agregar marcador</strong>. Ponle un nombre corto, como “Precio”, y guárdalo.
          </li>
          <li>
            Abre tus <strong>marcadores</strong>, toca <strong>Editar</strong>, entra a “Precio”, borra la dirección y pega el código.
          </li>
        </ol>
        <p>
          <strong>Para usarlo:</strong> abre un producto en una tienda, o la búsqueda de un remedio en Cruz Verde, Salcobrand, Dr. Simi o Novasalud. Cuando se vean los precios, abre tus marcadores y toca “Precio”.
        </p>
        <p className="text-muted-foreground">Solo lee la página cuando lo tocas. Algunas páginas bloquean este tipo de botón: si no pasa nada al tocarlo, es por eso.</p>
      </CardContent>
    </Card>
  );
}
