import { chileDate, dayText, nextValid, type StoreDay } from "@rastreador/core";
import { CalendarDays, ExternalLink } from "lucide-react";
import { timeAgo } from "@/lib/time";
import { cn } from "@/lib/utils";

/** Tiendas con descuento según el día, publicadas en los canales de la persona. Primero las que sirven para lo buscado. */
export function StoreDays({ fits, others }: { fits: StoreDay[]; others: StoreDay[] }) {
  if (!fits.length && !others.length) return null;
  return (
    <section aria-labelledby="dias" className="rounded-xl border bg-card p-4 shadow-soft sm:p-5">
      <h2 id="dias" className="flex items-center gap-2 font-medium">
        <CalendarDays aria-hidden className="size-4 shrink-0" />
        Tiendas con descuento por día
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {fits.length ? "Publicados en tus canales de Telegram. Confirma las condiciones antes de pagar." : "Tus canales de Telegram no publican descuentos por día para lo que buscas."}
      </p>
      {fits.length > 0 && <List deals={fits} />}
      {others.length > 0 && (
        <details className="mt-2">
          <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium text-brand hover:underline">
            Ver descuentos en otras categorías ({others.length})
          </summary>
          <List deals={others} />
        </details>
      )}
    </section>
  );
}

function List({ deals }: { deals: StoreDay[] }) {
  const today = chileDate();
  return (
    <ul className="mt-2 divide-y">
      {deals.map((d) => {
        const now = nextValid(d, today) === today;
        return (
          <li key={`${d.store}|${d.on}|${d.who}|${d.days.join()}`} className="flex items-start gap-3 py-3 text-sm">
            <span className="tabular w-12 shrink-0 font-semibold text-deal">
              {d.upTo && <span className="block text-xs font-normal">Hasta</span>}
              {d.percent}%
            </span>
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              <span className="font-medium">{d.store}</span>
              {d.on && ` en ${d.on.toLowerCase()}`}
              {d.who && ` con ${d.who}`}
              <span className={cn("block", now ? "font-medium text-deal" : "text-muted-foreground")}>
                {now && "Hoy · "}
                {dayText(d)}
              </span>
              {d.code && (
                <span className="block text-xs text-muted-foreground">
                  Código <span className="font-mono font-semibold select-all">{d.code}</span>
                </span>
              )}
              <span suppressHydrationWarning className="block text-xs text-muted-foreground">
                {d.weeks ? `Se publicó ${d.weeks} semanas ese día; la última, ` : "Publicado "}
                {timeAgo(new Date(d.seen))}
              </span>
            </span>
            {d.url && (
              <a
                href={d.url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Ver el mensaje sobre ${d.store}${d.on ? ` en ${d.on.toLowerCase()}` : ""}`}
                className="grid size-11 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <ExternalLink aria-hidden className="size-4" />
              </a>
            )}
          </li>
        );
      })}
    </ul>
  );
}
