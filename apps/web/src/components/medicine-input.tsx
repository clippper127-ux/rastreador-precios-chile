"use client";

import { suggestMedicines, type MedicineName } from "@rastreador/core";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

let loading: Promise<MedicineName[]> | undefined;
/** Una sola descarga por visita, recién cuando se usa el buscador. Si falla, se puede buscar igual. */
const loadNames = () =>
  (loading ??= fetch("/api/remedios/nombres")
    .then((r) => (r.ok ? (r.json() as Promise<MedicineName[]>) : Promise.reject(new Error())))
    .catch(() => {
      loading = undefined;
      return [];
    }));

/** Sin resultados: nombres parecidos a lo buscado, por si fue una falta de ortografía. */
export function DidYouMean({ query, onPick }: { query: string; onPick: (v: string) => void }) {
  const [names, setNames] = useState<MedicineName[]>([]);
  useEffect(() => {
    let on = true;
    void loadNames().then((n) => on && setNames(n));
    return () => {
      on = false;
    };
  }, []);
  const items = suggestMedicines(names, query, 4).filter((s) => s.text.toLowerCase() !== query.toLowerCase());
  if (!items.length) return null;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-1.5">
      <span className="mr-1 text-sm text-muted-foreground">Quizás quisiste decir:</span>
      {items.map((s) => (
        <Button key={s.text} type="button" variant="outline" size="sm" onClick={() => onPick(s.text)}>
          {s.text}
        </Button>
      ))}
    </div>
  );
}

/** Campo con sugerencias (patrón combobox): flechas para moverse, Enter para elegir, Escape para cerrar. */
export function MedicineInput({ value, onChange, onPick }: { value: string; onChange: (v: string) => void; onPick: (v: string) => void }) {
  const [names, setNames] = useState<MedicineName[]>([]);
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(-1);
  const listRef = useRef<HTMLUListElement>(null);
  const typed = useDeferredValue(value);
  const items = useMemo(() => suggestMedicines(names, typed), [names, typed]);
  // Si lo escrito ya es la única sugerencia, la lista no aporta nada.
  const show = open && items.length > 0 && !(items.length === 1 && items[0]!.text.toLowerCase() === value.trim().toLowerCase());

  const pick = (text: string) => {
    setOpen(false);
    setAt(-1);
    onPick(text);
  };
  const move = (to: number) => {
    setAt(to);
    listRef.current?.children[to]?.scrollIntoView({ block: "nearest" });
  };

  return (
    <div className="relative min-w-0 flex-1">
      <Input
        id="remedio"
        role="combobox"
        aria-expanded={show}
        aria-controls="remedio-lista"
        aria-autocomplete="list"
        aria-activedescendant={show && at >= 0 ? `remedio-${at}` : undefined}
        value={value}
        placeholder="Ej: losartán 50 mg"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="search"
        maxLength={80}
        onFocus={() => void loadNames().then(setNames)}
        onBlur={() => setOpen(false)}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
          setAt(-1);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            if (!items.length) return;
            e.preventDefault();
            if (!show) return setOpen(true);
            const n = items.length;
            // -1 es el campo: se vuelve a él al pasar los extremos.
            move(e.key === "ArrowDown" ? (at + 2) % (n + 1) - 1 : ((at + n + 1) % (n + 1)) - 1);
          } else if (e.key === "Enter") {
            if (show && at >= 0) {
              e.preventDefault();
              pick(items[at]!.text);
            } else setOpen(false);
          } else if (e.key === "Escape" && show) {
            e.preventDefault();
            setOpen(false);
          }
        }}
      />
      <span role="status" className="sr-only">
        {show ? `${items.length} ${items.length === 1 ? "sugerencia" : "sugerencias"}` : ""}
      </span>
      <div hidden={!show} className="absolute inset-x-0 top-full z-20 mt-1.5 overflow-hidden rounded-xl border bg-card shadow-lg">
        {items[0]?.fixed && <p className="px-4 pt-2.5 text-xs text-muted-foreground">Quizás quisiste decir</p>}
        <ul ref={listRef} id="remedio-lista" role="listbox" aria-label="Sugerencias de remedios" className="max-h-80 overflow-y-auto py-1">
          {items.map((s, i) => (
            <li
              key={s.text}
              id={`remedio-${i}`}
              role="option"
              aria-selected={i === at}
              // mousedown y no click: el campo no alcanza a perder el foco y cerrar la lista.
              onMouseDown={(e) => {
                e.preventDefault();
                pick(s.text);
              }}
              onMouseEnter={() => setAt(i)}
              className={cn("flex min-h-11 cursor-pointer items-center px-4 text-sm", i === at && "bg-muted")}
            >
              {s.text}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
