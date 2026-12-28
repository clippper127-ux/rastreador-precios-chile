"use client";

import { Children, useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

const STEP = 10;

/** Los productos de a 10: la página parte corta y el resto se pide con un botón. */
export function ShowMore({ children }: { children: ReactNode }) {
  const items = Children.toArray(children);
  const [visible, setVisible] = useState(STEP);
  const firstNew = useRef<HTMLDivElement>(null);
  const left = items.length - visible;

  // Al mostrar más, el foco pasa al primer producto nuevo: el teclado y el lector de pantalla siguen desde ahí.
  useEffect(() => {
    if (visible > STEP) firstNew.current?.focus({ preventScroll: true });
  }, [visible]);

  return (
    <>
      <div className="grid gap-4 lg:grid-cols-2">
        {items.slice(0, visible).map((item, i) => {
          const isNew = visible > STEP && i === visible - STEP;
          return (
            <div key={i} ref={isNew ? firstNew : undefined} tabIndex={isNew ? -1 : undefined} className="grid min-w-0 rounded-xl">
              {item}
            </div>
          );
        })}
      </div>
      {left > 0 && (
        <div className="flex flex-col items-center gap-2">
          <Button type="button" variant="outline" className="h-11 px-5" onClick={() => setVisible((v) => v + STEP)}>
            Ver {Math.min(STEP, left)} más
          </Button>
          <p className="text-sm text-muted-foreground">
            Mostrando {visible} de {items.length} productos
          </p>
        </div>
      )}
    </>
  );
}
