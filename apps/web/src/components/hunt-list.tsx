"use client";

import { foldText, type HuntSource, HUNT_KIND_LABEL } from "@rastreador/core";
import { ChevronDown, ExternalLink, ThumbsDown, ThumbsUp } from "lucide-react";
import { useId, useState } from "react";
import { CopyCodeButton } from "@/components/copy-code-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/** Un código o un descuento con tarjeta, listo para mostrar en una línea. */
export interface HuntRow {
  key: string;
  /** Código o banco. */
  lead: string;
  /** Es un código: se copia. */
  code: boolean;
  text: string;
  /** En qué aplica: "Solo servicios". */
  note?: string;
  /** Lo que dice la ficha del descuento. */
  detail?: string;
  /** "hace 4 días". */
  seen?: string;
  badge?: { text: string; variant: "deal" | "caution" | "danger" | "brand" | "outline" };
  conditions?: string;
  bins?: string[];
  reasons: string[];
  quote?: string;
  sources: HuntSource[];
}

const STEP = 10;
const day = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("es-CL", { day: "numeric", month: "short" });

/** Primero los mejores; el resto en la misma lista, con buscador y de a 10. */
export function HuntList({ title, hint, best, rest, restTitle, placeholder }: { title: string; hint?: string; best: HuntRow[]; rest: HuntRow[]; restTitle: string; placeholder: string }) {
  const id = useId();
  const [typed, setTyped] = useState("");
  const [limit, setLimit] = useState(STEP);
  const words = foldText(typed).split(/\s+/).filter(Boolean);
  const found = words.length ? rest.filter((r) => words.every((w) => foldText([r.lead, r.text, r.note, r.conditions, r.badge?.text].filter(Boolean).join(" ")).includes(w))) : rest;
  const shown = found.slice(0, limit);
  return (
    <section aria-labelledby={`${id}-t`} className="flex flex-col gap-3">
      {best.length > 0 && (
        <>
          <div>
            <h3 id={`${id}-t`} className="font-medium">
              {title} <span className="text-muted-foreground">({best.length})</span>
            </h3>
            {hint && <p className="text-sm text-muted-foreground">{hint}</p>}
          </div>
          <HuntRows rows={best} />
        </>
      )}
      {rest.length > 0 && (
        <>
          <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
            <h3 id={best.length ? undefined : `${id}-t`} className="font-medium">
              {restTitle} <span className="text-muted-foreground">({rest.length})</span>
            </h3>
            {rest.length > 8 && (
              <div className="w-full sm:w-72">
                <label htmlFor={`${id}-q`} className="sr-only">
                  Buscar en {restTitle.toLowerCase()}
                </label>
                <Input
                  id={`${id}-q`}
                  type="search"
                  autoComplete="off"
                  maxLength={40}
                  placeholder={placeholder}
                  value={typed}
                  onChange={(e) => {
                    setTyped(e.target.value);
                    setLimit(STEP);
                  }}
                />
              </div>
            )}
          </div>
          <p role="status" className={cn("text-sm text-muted-foreground", !words.length && "sr-only")}>
            {words.length > 0 && (found.length ? `${found.length} ${found.length === 1 ? "resultado" : "resultados"}` : "Sin resultados. Prueba con otra palabra.")}
          </p>
          {shown.length > 0 && <HuntRows rows={shown} />}
          {found.length > shown.length && (
            <Button variant="outline" size="sm" className="self-center" onClick={() => setLimit(limit + STEP)}>
              Mostrar {Math.min(STEP, found.length - shown.length)} más (quedan {found.length - shown.length})
            </Button>
          )}
        </>
      )}
    </section>
  );
}

export function HuntRows({ rows }: { rows: HuntRow[] }) {
  return (
    <ul className="divide-y overflow-hidden rounded-xl border bg-card shadow-soft">
      {rows.map((r) => (
        <Row key={r.key} r={r} />
      ))}
    </ul>
  );
}

/** Código, de cuánto es y copiar. Condiciones y fuentes se abren al tocarla. */
function Row({ r }: { r: HuntRow }) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  return (
    <li>
      <div className="flex items-center gap-1 pr-2">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panel}
          onClick={() => setOpen(!open)}
          className="flex min-h-12 min-w-0 flex-1 items-center gap-3 py-2 pl-4 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
        >
          <span className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-4">
            <span className="flex min-w-0 flex-wrap items-center gap-2 sm:w-64 sm:shrink-0">
              <span className={cn("font-semibold break-all", r.code && "font-mono tracking-wide", r.badge?.variant === "danger" && "line-through")}>{r.lead}</span>
              {r.badge && <Badge variant={r.badge.variant}>{r.badge.text}</Badge>}
              {r.seen && <span className="ml-auto text-xs text-muted-foreground sm:hidden">{r.seen}</span>}
            </span>
            <span className="flex min-w-0 flex-1 flex-col text-sm">
              <span className={cn("[overflow-wrap:anywhere]", !open && "line-clamp-1")}>{r.text}</span>
              {r.note && <span className="text-xs text-muted-foreground">{r.note}</span>}
            </span>
            {r.seen && <span className="hidden shrink-0 text-xs text-muted-foreground sm:block">{r.seen}</span>}
          </span>
          <ChevronDown aria-hidden className={cn("size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", open && "rotate-180")} />
        </button>
        {r.code && r.badge?.variant !== "danger" && <CopyCodeButton code={r.lead} compact />}
      </div>
      <div id={panel} hidden={!open} className="px-4 pb-4">
        {open && (
          <div className="flex flex-col gap-2 text-sm">
            {r.detail && <p>{r.detail}</p>}
            {r.conditions && <p className={cn(r.detail && "text-muted-foreground")}>{r.conditions}</p>}
            {!!r.bins?.length && (
              <p>
                Tarjetas que empiezan con: <span className="font-mono font-medium">{r.bins.map((b) => `${b.slice(0, 4)} ${b.slice(4)}`).join(" · ")}</span>
              </p>
            )}
            {r.reasons.length > 0 && <p className="text-muted-foreground">{r.reasons.join(" · ")}</p>}
            {r.quote && <blockquote className="border-l-2 pl-3 text-xs text-muted-foreground italic [overflow-wrap:anywhere]">“{r.quote}”</blockquote>}
            <ul aria-label="Fuentes" className="flex flex-col gap-1 text-xs text-muted-foreground">
              {r.sources.map((s, i) => (
                <li key={i} className="flex min-w-0 items-center gap-1.5">
                  {s.works === true && <ThumbsUp aria-label="Dice que funcionó" className="size-3.5 shrink-0 text-deal" />}
                  {s.works === false && <ThumbsDown aria-label="Dice que ya no funciona" className="size-3.5 shrink-0 text-danger" />}
                  <span className="shrink-0">{HUNT_KIND_LABEL[s.kind]}:</span>
                  {s.url ? (
                    <a href={s.url} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex min-h-6 min-w-0 items-center gap-1 underline underline-offset-4 hover:text-foreground">
                      <span className="truncate">{s.title}</span>
                      <ExternalLink aria-hidden className="size-3 shrink-0" />
                    </a>
                  ) : (
                    <span className="truncate">{s.title}</span>
                  )}
                  {s.date && <span className="shrink-0">· {day(s.date)}</span>}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </li>
  );
}
