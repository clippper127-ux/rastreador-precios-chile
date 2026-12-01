"use client";

import { Bell, Radio, Sparkles } from "lucide-react";
import { useOptimistic, useTransition } from "react";
import { setPause, type PauseKind } from "@/app/alert-actions";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

const ITEMS: { kind: PauseKind; icon: typeof Bell; title: string; on: string; off: string }[] = [
  {
    kind: "alerts",
    icon: Bell,
    title: "Alertas",
    on: "Te llegan los avisos de precio, de listas y de ofertas.",
    off: "No te llega ningún aviso. Lo que pase mientras tanto no se envía después.",
  },
  {
    kind: "radar",
    icon: Radio,
    title: "Radar de ofertas",
    on: "Se leen tus canales y grupos de Telegram.",
    off: "No se leen canales ni grupos, ni se marcan ofertas destacadas.",
  },
  {
    kind: "ai",
    icon: Sparkles,
    title: "IA (Gemini)",
    on: "Resúmenes de conversación y búsqueda por foto.",
    off: "No se usa la API de Gemini: sin resúmenes ni reconocimiento de fotos.",
  },
];

export function PauseSettings({ paused }: { paused: Record<PauseKind, boolean> }) {
  const [pending, start] = useTransition();
  const [state, setState] = useOptimistic(paused, (s, [k, v]: [PauseKind, boolean]) => ({ ...s, [k]: v }));

  return (
    <Card id="pausas" className="scroll-mt-20 lg:col-span-2">
      <CardHeader>
        <CardTitle>Pausas</CardTitle>
        <CardDescription>Apaga por un rato lo que no necesites. Se reanuda cuando vuelvas a activarlo.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 md:grid-cols-3">
        {ITEMS.map(({ kind, icon: Icon, title, on, off }) => {
          const active = !state[kind];
          return (
            <div key={kind} className={cn("flex flex-col gap-2 rounded-xl p-4", active ? "bg-muted/60" : "bg-caution-soft")}>
              <div className="flex items-center justify-between gap-3">
                <span id={`pausa-${kind}`} className="flex items-center gap-2 font-medium">
                  <Icon aria-hidden className="size-4 text-brand" />
                  {title}
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={active}
                  aria-labelledby={`pausa-${kind}`}
                  disabled={pending}
                  onClick={() =>
                    start(async () => {
                      setState([kind, active]);
                      await setPause(kind, active);
                    })
                  }
                  className={cn(
                    "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60",
                    active ? "bg-brand" : "bg-muted-foreground/40",
                  )}
                >
                  <span
                    aria-hidden
                    className={cn(
                      "inline-block size-5 rounded-full bg-background shadow transition-transform",
                      active ? "translate-x-5.5" : "translate-x-0.5",
                    )}
                  />
                </button>
              </div>
              <p className="text-sm font-medium">{active ? "Activo" : "En pausa"}</p>
              <p className="text-sm text-muted-foreground">{active ? on : off}</p>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
