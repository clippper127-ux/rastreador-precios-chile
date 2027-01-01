"use client";

import type { CapturedProduct } from "@rastreador/core";
import { useEffect, useState } from "react";

/*
 * Precios de farmacias leídos con el botón del celular. Cada página se abre en su propia pestaña, así que se pasan por
 * el almacenamiento de este navegador: no van al servidor y se borran a las 2 horas.
 */
const KEY = "rastreador:farmacias";
const KEEP_MS = 2 * 3_600_000;
type Saved = Record<string, { at: number; results: CapturedProduct[] }>;

function read(): Saved {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Saved;
    const fresh = Object.fromEntries(Object.entries(all).filter(([, v]) => Date.now() - v.at < KEEP_MS && Array.isArray(v.results)));
    if (Object.keys(fresh).length !== Object.keys(all).length) localStorage.setItem(KEY, JSON.stringify(fresh));
    return fresh;
  } catch {
    return {};
  }
}

/** Devuelve si se pudo guardar (en navegación privada puede estar bloqueado). */
export function savePhoneFinds(id: string, results: CapturedProduct[]): boolean {
  const all = read();
  const urls = new Set(results.map((r) => r.url));
  all[id] = { at: Date.now(), results: [...results, ...(all[id]?.results ?? []).filter((r) => !urls.has(r.url))].slice(0, 60) };
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
    return true;
  } catch {
    return false;
  }
}

/** Lo leído, al día cuando vuelves a esta pestaña. */
export function usePhoneFinds(): Saved {
  const [finds, setFinds] = useState<Saved>({});
  useEffect(() => {
    const load = () => setFinds(read());
    load();
    window.addEventListener("storage", load);
    window.addEventListener("pageshow", load);
    document.addEventListener("visibilitychange", load);
    return () => {
      window.removeEventListener("storage", load);
      window.removeEventListener("pageshow", load);
      document.removeEventListener("visibilitychange", load);
    };
  }, []);
  return finds;
}
