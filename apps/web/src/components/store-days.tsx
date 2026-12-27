import { chileDate, dayText, nextValid, type StoreDay } from "@rastreador/core";
import { CalendarDays, ExternalLink } from "lucide-react";
import { SixDigitsTag } from "@/components/six-digits-tag";
import { timeAgo } from "@/lib/time";
import { cn } from "@/lib/utils";

/** Las categorías van en minúscula; lo anotado a mano ya viene escrito como corresponde. */
const topicText = (d: StoreDay) => (d.match ? d.on : d.on?.toLowerCase());

/** Descuentos por día de las tiendas donde apareció lo buscado, de páginas oficiales y de los canales de la persona. */
export function StoreDays({ deals }: { deals: StoreDay[] }) {
  if (!deals.length) return null;
  return (
    <section aria-labelledby="dias" className="rounded-xl border bg-card p-4 shadow-soft sm:p-5">
      <h2 id="dias" className="flex items-center gap-2 font-medium">
        <CalendarDays aria-hidden className="size-4 shrink-0" />
        Descuentos por día en estas tiendas
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">De las páginas de los bancos y de tus canales de Telegram. Confirma las condiciones antes de pagar.</p>
      <List deals={deals} />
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
              {d.on && ` en ${topicText(d)}`}
              {d.who && ` con ${d.who}`}
              <span className={cn("block", now ? "font-medium text-deal" : "text-muted-foreground")}>
                {now && "Hoy · "}
                {dayText(d)}
                {d.where && d.where !== "ambos" && ` · ${d.where === "local" ? "Solo en tienda" : "Solo online"}`}
              </span>
              {d.sixDigits && <SixDigitsTag />}
              {d.detail && <span className="block text-xs text-muted-foreground">{d.detail}</span>}
              {d.code && (
                <span className="block text-xs text-muted-foreground">
                  Código <span className="font-mono font-semibold select-all">{d.code}</span>
                </span>
              )}
              <span suppressHydrationWarning className="block text-xs text-muted-foreground">
                {d.official ? (
                  d.unconfirmed ? "Por confirmar: revísalo antes de comprar" : `Página oficial, revisada el ${Number(d.seen.slice(8, 10))}/${Number(d.seen.slice(5, 7))}`
                ) : (
                  <>
                    {d.weeks ? `Telegram: se publicó ${d.weeks} semanas ese día; la última, ` : "Telegram: publicado "}
                    {timeAgo(new Date(d.seen))}
                  </>
                )}
              </span>
            </span>
            {d.url && (
              <a
                href={d.url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`${d.official ? "Ver la página del descuento de" : "Ver el mensaje sobre"} ${d.store}${d.on ? ` en ${topicText(d)}` : ""}${d.who ? ` con ${d.who}` : ""}`}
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
