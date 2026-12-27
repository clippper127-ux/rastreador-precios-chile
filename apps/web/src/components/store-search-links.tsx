"use client";

import { Check, Copy, ExternalLink, Loader2, Minus, Store, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

export interface StoreLink {
  id: string;
  name: string;
  url: string;
  /** La extensión trae los resultados de esta tienda a la comparación. */
  viaExtension: boolean;
  /** La extensión la busca sola al abrir los resultados. */
  auto: boolean;
  captured: boolean;
}

type Status = "pending" | "searching" | "done" | "empty" | "timeout" | "error";
type Progress =
  | { type: "started"; count: number }
  | { type: "store"; id: string; status: Exclude<Status, "pending">; count?: number }
  | { type: "error"; message: string }
  | { type: "finished" };

const AUTO_KEY = "rastreador:busqueda-automatica";
const NO_REPLY =
  "La extensión no respondió. Recarga esta página (F5) y vuelve a intentar; si sigue igual, recarga la extensión en chrome://extensions y después esta página.";

/**
 * "Buscar en todas las tiendas grandes", arriba de los resultados. Le pide a la extensión
 * (instalada en tu Chrome) que abra la búsqueda de cada tienda en una pestaña de fondo, lea los resultados
 * que la tienda muestra y la cierre; la página se refresca con lo que llega.
 */
export function RetailSearch({ links, query }: { links: StoreLink[]; query: string }) {
  const router = useRouter();
  const [ext, setExt] = useState<string | null>(null);
  const [status, setStatus] = useState<Record<string, { s: Status; count?: number }>>({});
  const [running, setRunning] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** Pasó el tiempo de espera y la extensión no se anunció: en este navegador no está. */
  const [missing, setMissing] = useState(false);
  const watchdog = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retail = links.filter((l) => l.viaExtension);
  const autoNames = new Intl.ListFormat("es").format(retail.filter((l) => l.auto).map((l) => l.name));
  // `null` hasta leer la preferencia guardada: así no parte una búsqueda que la persona ya había apagado.
  const [autoPref, setAuto] = useState<boolean | null>(null);
  const auto = autoPref === true;
  useEffect(() => {
    let on = true;
    try {
      on = localStorage.getItem(AUTO_KEY) !== "0";
    } catch {
      /* almacenamiento bloqueado */
    }
    // Se lee después de montar: el servidor no la conoce.
    setAuto(on);
  }, []);

  useEffect(() => () => {
    if (watchdog.current) clearTimeout(watchdog.current);
  }, []);

  useEffect(() => {
    const t = setTimeout(() => setMissing(!document.documentElement.dataset.rastreadorExt), 1500);
    return () => clearTimeout(t);
  }, []);

  // ¿Está la extensión (v0.3+)? El puente marca <html data-rastreador-ext> y responde "ready".
  useEffect(() => {
    setExt(document.documentElement.dataset.rastreadorExt ?? null);
    const onMsg = (e: MessageEvent) => {
      if (e.source !== window || e.origin !== location.origin) return;
      const d = e.data as { source?: string; type?: string; version?: string; progress?: Progress } | null;
      if (d?.source !== "rastreador-ext") return;
      if (d.type === "ready") setExt(d.version ?? "?");
      if (d.type === "progress" && d.progress) {
        const p = d.progress;
        if (watchdog.current) clearTimeout(watchdog.current);
        if (p.type === "started") return;
        if (p.type === "error") {
          setProblem(/invalidated/i.test(p.message) ? NO_REPLY : `La extensión dio un error: ${p.message}`);
          return;
        }
        if (p.type === "finished") {
          setRunning(false);
          router.refresh();
        } else {
          setStatus((prev) => ({ ...prev, [p.id]: { s: p.status, count: p.count } }));
          if (p.status === "done") router.refresh();
        }
      }
    };
    window.addEventListener("message", onMsg);
    window.postMessage({ source: "rastreador-app", type: "hello" }, location.origin);
    return () => window.removeEventListener("message", onMsg);
  }, [router]);

  // Al abrir los resultados, la extensión busca sola en las tiendas que lo permiten. Una vez por búsqueda en esta pestaña.
  useEffect(() => {
    if (!ext || !auto) return;
    const key = `rastreador:auto:${query}`;
    const todo = retail.filter((l) => l.auto && !l.captured);
    if (!todo.length || sessionStorage.getItem(key)) return;
    // Una espera corta: si cambias la búsqueda de inmediato, no se abren pestañas de más.
    const t = setTimeout(() => {
      sessionStorage.setItem(key, "1");
      search(todo);
    }, 1200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `retail` cambia en cada actualización de la página
  }, [ext, auto, query]);

  const [copied, setCopied] = useState(false);
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(location.href);
      setCopied(true);
    } catch {
      /* sin permiso para copiar: queda la dirección del navegador */
    }
  }

  function toggleAuto(on: boolean) {
    setAuto(on);
    try {
      localStorage.setItem(AUTO_KEY, on ? "1" : "0");
    } catch {
      /* almacenamiento bloqueado: vale solo para esta página */
    }
  }

  function search(stores: StoreLink[]) {
    setRunning(true);
    setProblem(null);
    if (watchdog.current) clearTimeout(watchdog.current);
    // Si la extensión no confirma en 5 s, no se queda "buscando" para siempre.
    watchdog.current = setTimeout(() => {
      setRunning(false);
      setProblem(NO_REPLY);
    }, 5000);
    setStatus(Object.fromEntries(stores.map((l) => [l.id, { s: "pending" as Status }])));
    window.postMessage(
      { source: "rastreador-app", type: "searchAll", query, stores: stores.map((l) => ({ id: l.id, name: l.name, url: l.url })) },
      location.origin,
    );
  }

  const ran = Object.keys(status).length > 0;
  const label: Record<Status, string> = {
    pending: "en espera",
    searching: "buscando…",
    done: "listo",
    empty: "sin resultados",
    timeout: "no respondió",
    error: "no se pudo",
  };

  if (!retail.length) return null;
  const names = new Intl.ListFormat("es").format(retail.map((l) => l.name));
  if (!ext) {
    if (!missing) return null;
    return (
      <section aria-labelledby="retail" className="rounded-xl border bg-card p-4 shadow-soft sm:p-5">
        <h2 id="retail" className="font-medium">Faltan las tiendas grandes</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {names} solo muestran todo su catálogo dentro de tu Chrome, con la extensión de Rastreador. Este navegador no la tiene: abre esta misma búsqueda en tu Chrome del computador.
        </p>
        <Button size="sm" variant="outline" className="mt-3" onClick={copyLink}>
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          {copied ? "Link copiado" : "Copiar link de esta búsqueda"}
        </Button>
      </section>
    );
  }

  return (
    <section aria-label="Tiendas grandes" className="flex flex-col gap-2 rounded-xl border bg-card p-4 shadow-soft sm:p-5">
      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={() => search(retail)} disabled={running}>
          {running ? <Loader2 aria-hidden className="animate-spin" /> : <Store aria-hidden />}
          {running ? "Buscando en las tiendas…" : `Buscar en las ${retail.length} tiendas grandes`}
        </Button>
        <p className="min-w-0 flex-1 basis-60 text-sm text-muted-foreground">{names}. Se abren en pestañas de fondo y se cierran solas.</p>
      </div>
      {autoNames && (
        <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
          <input type="checkbox" checked={auto} onChange={(e) => toggleAuto(e.target.checked)} className="size-4 shrink-0 accent-brand" />
          Buscar automáticamente en {autoNames}
        </label>
      )}
      {problem && (
        <p role="alert" className="text-sm text-danger">
          {problem}
        </p>
      )}
      {ran && !problem && (
        <ul aria-live="polite" className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {retail.filter((l) => status[l.id]).map((l) => {
            const st = status[l.id]?.s ?? "pending";
            return (
              <li key={l.id} className="flex items-center gap-1.5">
                {st === "searching" ? (
                  <Loader2 aria-hidden className="size-3.5 animate-spin text-muted-foreground" />
                ) : st === "done" ? (
                  <Check aria-hidden className="size-3.5 text-deal" />
                ) : st === "pending" ? (
                  <Minus aria-hidden className="size-3.5 text-muted-foreground" />
                ) : (
                  <X aria-hidden className="size-3.5 text-caution" />
                )}
                <span className="font-medium">{l.name}</span>
                <span className="text-muted-foreground">
                  {st === "done" && status[l.id]?.count != null ? `${status[l.id]!.count} productos` : label[st]}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Un botón por tienda con la búsqueda ya hecha. */
export function StoreSearchLinks({ links }: { links: StoreLink[] }) {
  const router = useRouter();
  const [watching, setWatching] = useState(false);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearInterval(timer.current);
  }, []);

  function startWatching() {
    if (timer.current) clearInterval(timer.current);
    setWatching(true);
    const until = Date.now() + 2 * 60_000;
    timer.current = setInterval(() => {
      if (Date.now() > until) {
        clearInterval(timer.current!);
        setWatching(false);
        return;
      }
      router.refresh();
    }, 4000);
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        {links.map((l) => (
          <Button key={l.id} asChild variant={l.captured ? "secondary" : "outline"} size="sm">
            <a href={l.url} target="_blank" rel="noopener noreferrer" onClick={() => document.documentElement.dataset.rastreadorExt && l.viaExtension && startWatching()}>
              {l.captured ? "✓ " : ""}
              {l.name}
              <ExternalLink aria-hidden />
            </a>
          </Button>
        ))}
      </div>
      {watching && (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 aria-hidden className="size-4 animate-spin" />
          Esperando los resultados de la extensión… aparecerán aquí.
        </p>
      )}
    </div>
  );
}
