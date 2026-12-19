"use client";

import { Loader2, Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState } from "react";
import { startCouponHunt, type HuntStartResult } from "@/app/coupon-hunt-actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const SUGGESTED = ["Paris", "Falabella", "Ripley", "Lider", "Jumbo", "Mercado Libre", "PedidosYa", "AliExpress"];

/** Formulario del buscador profundo: tienda (o producto/categoría). */
export function CouponHuntForm({ defaultStore = "" }: { defaultStore?: string }) {
  const [state, action, pending] = useActionState<HuntStartResult, FormData>(startCouponHunt, undefined);
  const [store, setStore] = useState(defaultStore);
  return (
    <form action={action} className="flex flex-col gap-4 rounded-2xl border bg-card p-4 shadow-soft sm:p-5">
      <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="hunt-store">Tienda</Label>
          <Input id="hunt-store" name="store" value={store} onChange={(e) => setStore(e.target.value)} placeholder="Ej: Paris, PedidosYa, Shein" autoComplete="off" maxLength={40} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="hunt-extra">Producto o categoría (opcional)</Label>
          <Input id="hunt-extra" name="extra" placeholder="Ej: zapatillas, supermercado, tecnología" autoComplete="off" maxLength={60} />
        </div>
        <Button type="submit" disabled={pending} className="sm:h-10">
          {pending ? <Loader2 aria-hidden className="animate-spin" /> : <Sparkles aria-hidden />}
          {pending ? "Empezando…" : "Buscar a fondo"}
        </Button>
      </div>
      <div className="flex flex-wrap gap-1.5" aria-label="Tiendas sugeridas">
        {SUGGESTED.map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => setStore(s)}
            className="rounded-full border px-3 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-4 focus-visible:ring-ring/15 focus-visible:outline-none"
          >
            {s}
          </button>
        ))}
      </div>
      {state?.error && (
        <p role="alert" className="text-sm text-danger">
          {state.error}
        </p>
      )}
    </form>
  );
}

/** Recarga los resultados cada pocos segundos mientras la búsqueda sigue (máx. 20 min). */
export function HuntAutoRefresh({ active }: { active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const started = Date.now();
    const t = setInterval(() => {
      if (Date.now() - started > 20 * 60_000) return clearInterval(t);
      router.refresh();
    }, 5_000);
    return () => clearInterval(t);
  }, [active, router]);
  return null;
}
