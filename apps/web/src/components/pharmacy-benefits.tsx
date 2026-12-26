"use client";

import { BENEFIT_GROUPS, BENEFITS_CHECKED_ON, benefitDays, benefitsOn, formatCLP, nextDays, type PharmacyBenefit } from "@rastreador/core";
import { ExternalLink } from "lucide-react";
import { useCallback, useState, useSyncExternalStore } from "react";
import { PharmacyLogo } from "@/components/pharmacy-logo";
import { cn } from "@/lib/utils";

const KEY = "remedios:beneficios";
const EVENT = "remedios:beneficios";
const subscribe = (cb: () => void) => {
  window.addEventListener(EVENT, cb);
  window.addEventListener("storage", cb);
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener("storage", cb);
  };
};
const read = () => {
  try {
    return localStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
};

/** Los bancos y beneficios que tienes. Se recuerdan solo en este navegador. */
export function useMyBenefits(): [string[], (g: string) => void] {
  const raw = useSyncExternalStore(subscribe, read, () => "");
  const groups = raw.split("|").filter((g) => BENEFIT_GROUPS.includes(g));
  const toggle = useCallback((g: string) => {
    const now = read().split("|").filter(Boolean);
    try {
      localStorage.setItem(KEY, (now.includes(g) ? now.filter((x) => x !== g) : [...now, g]).join("|"));
    } catch {
      /* navegación privada: no se recuerda */
    }
    window.dispatchEvent(new Event(EVENT));
  }, []);
  return [groups, toggle];
}

const WHERE = { local: "Solo en el local", online: "Solo en la web o app", ambos: "En el local y la web" };
const shortDate = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("es-CL", { day: "numeric", month: "long", timeZone: "UTC" });
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Descuentos en farmacias por día de la semana, con tus bancos primero. */
export function PharmacyBenefits() {
  const [groups, toggle] = useMyBenefits();
  const [pick, setPick] = useState(0);
  const days = nextDays();
  const day = days[pick]!;
  const { valid, expired } = benefitsOn(day.date, groups);

  return (
    <section aria-labelledby="descuentos" className="flex flex-col gap-4 rounded-xl border bg-card p-4 shadow-soft">
      <div>
        <h2 id="descuentos" className="font-medium">
          Descuentos por día
        </h2>
        <p className="text-sm text-muted-foreground">Con tu banco, caja o club. No se suman a otras ofertas.</p>
      </div>

      <div role="group" aria-label="Día" className="-mx-1 flex gap-1.5 overflow-x-auto px-1 py-1">
        {days.map((d, i) => (
          <button
            key={d.date}
            type="button"
            aria-pressed={i === pick}
            suppressHydrationWarning
            onClick={() => setPick(i)}
            className={cn("min-h-11 shrink-0 rounded-full border px-4 text-sm font-medium transition-colors", i === pick ? "border-foreground bg-foreground text-background" : "hover:bg-muted")}
          >
            {i === 0 ? "Hoy" : cap(d.name)}
          </button>
        ))}
      </div>

      <details>
        <summary className="cursor-pointer text-sm font-medium">{groups.length ? `Mis bancos y beneficios: ${groups.join(", ")}` : "Elige tus bancos y beneficios"}</summary>
        <div role="group" aria-label="Mis bancos y beneficios" className="mt-3 flex flex-wrap gap-1.5">
          {BENEFIT_GROUPS.map((g) => (
            <button
              key={g}
              type="button"
              aria-pressed={groups.includes(g)}
              onClick={() => toggle(g)}
              className={cn("min-h-11 rounded-full border px-4 text-sm transition-colors", groups.includes(g) ? "border-brand bg-brand/10 text-brand" : "hover:bg-muted")}
            >
              {g}
            </button>
          ))}
        </div>
        <p className="mt-2 text-xs text-muted-foreground">Se recuerda solo en este navegador. Sin elegir ninguno, se muestran todos.</p>
      </details>

      {valid.length ? (
        <ul className="flex flex-col divide-y" suppressHydrationWarning>
          {valid.map((b) => (
            <Benefit key={b.id} b={b} />
          ))}
        </ul>
      ) : (
        <p className="text-sm">No hay descuentos vigentes para ese día{groups.length ? " con lo que elegiste" : ""}.</p>
      )}

      {expired.length > 0 && (
        <details>
          <summary className="cursor-pointer text-sm text-muted-foreground hover:text-foreground">Vencidos hace poco: revisa si los renovaron ({expired.length})</summary>
          <ul className="mt-1 flex flex-col divide-y">
            {expired.map((b) => (
              <Benefit key={b.id} b={b} old />
            ))}
          </ul>
        </details>
      )}
      <p className="text-xs text-muted-foreground">Revisado el {shortDate(BENEFITS_CHECKED_ON)}. Hay remedios excluidos, como los oncológicos: confirma las condiciones antes de comprar.</p>
    </section>
  );
}

function Benefit({ b, old = false }: { b: PharmacyBenefit; old?: boolean }) {
  return (
    <li className="flex items-start gap-3 py-3 text-sm">
      <span className="flex shrink-0 flex-col gap-1.5 sm:flex-row sm:gap-3">
        <PharmacyLogo store={b.store} />
        <span className={cn("tabular w-12 font-semibold", old ? "text-muted-foreground" : "text-deal")}>
          {b.percent && b.upTo && <span className="block text-xs font-normal">Hasta</span>}
          {b.percent ? `${b.percent}%` : "Dcto."}
        </span>
      </span>
      <span className="min-w-0 flex-1">
        <span className="font-medium">{b.store}</span> con {b.who}
        <span className="block text-xs text-muted-foreground">
          {b.detail} {WHERE[b.where]}
          {b.cap ? `, tope ${formatCLP(b.cap)} por compra` : ""}.
        </span>
        <span className="block text-xs text-muted-foreground">
          {cap(benefitDays(b))}
          {b.until ? ` · ${old ? "venció" : "hasta"} el ${shortDate(b.until)}` : ""}
        </span>
        {b.unconfirmed && <span className="block text-xs text-caution">No pude confirmarlo en la página del banco: revísalo antes de ir.</span>}
      </span>
      <a href={b.source} target="_blank" rel="noopener noreferrer" aria-label={`Condiciones de ${b.store} con ${b.who}`} className="grid size-11 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground">
        <ExternalLink aria-hidden className="size-4" />
      </a>
    </li>
  );
}
