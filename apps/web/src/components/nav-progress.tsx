"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

const EVENT = "rastreador:navegando";

/** Para navegaciones hechas con código (router.push): los links y formularios se detectan solos. */
export const startNavigation = () => window.dispatchEvent(new Event(EVENT));

/** Barra arriba que aparece apenas tocas un link y se va cuando la página nueva está lista. */
export function NavProgress() {
  const here = `${usePathname()}?${useSearchParams()}`;
  // Se guarda desde qué dirección se salió: al cambiar la dirección, la barra se apaga sola.
  const [from, setFrom] = useState<string | null>(null);
  const loading = from === here;

  useEffect(() => {
    const start = () => setFrom(here);
    const onClick = (e: MouseEvent) => {
      if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a");
      if (!a?.href || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
      const to = new URL(a.href);
      if (to.origin === location.origin && to.pathname + to.search !== location.pathname + location.search) start();
    };
    const onSubmit = (e: SubmitEvent) => {
      const f = e.target as HTMLFormElement;
      if (f.method === "get" && f.getAttribute("action")?.startsWith("/")) start();
    };
    const stop = () => setFrom(null);
    document.addEventListener("click", onClick, true);
    document.addEventListener("submit", onSubmit, true);
    window.addEventListener(EVENT, start);
    window.addEventListener("pageshow", stop);
    return () => {
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("submit", onSubmit, true);
      window.removeEventListener(EVENT, start);
      window.removeEventListener("pageshow", stop);
    };
  }, [here]);

  // Si la navegación se corta (sin internet), no queda pegada.
  useEffect(() => {
    if (!loading) return;
    const t = setTimeout(() => setFrom(null), 20_000);
    return () => clearTimeout(t);
  }, [loading]);

  if (!loading) return null;
  return (
    <div role="progressbar" aria-label="Cargando" className="fixed inset-x-0 top-0 z-50 h-1 overflow-hidden bg-brand/20">
      <div className="nav-progress h-full w-2/5 rounded-full bg-brand" />
    </div>
  );
}
