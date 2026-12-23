import { formatCLP } from "@rastreador/core";
import { ExternalLink, MessagesSquare, Search, Send, ShoppingCart } from "lucide-react";
import type { Metadata } from "next";
import Form from "next/form";
import Link from "next/link";
import { CopyCodeButton } from "@/components/copy-code-button";
import { DealVote } from "@/components/deal-vote";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { RadarTabs } from "@/components/radar-tabs";
import { TrackLinkButton } from "@/components/track-link-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getSentDeals, SENT_VIEWS, type SentDeal, type SentView } from "@/lib/sent-deals";
import { requireUser } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Ofertas enviadas" };

const VIEW_LABEL: Record<SentView, string> = { todas: "Todas", sirven: "Me sirven", sigo: "De lo que sigo" };
const TZ = "America/Santiago";
const dayKey = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: TZ });
const time = (d: Date) => d.toLocaleTimeString("es-CL", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function dayLabel(d: Date, now = new Date()): string {
  const key = dayKey(d);
  if (key === dayKey(now)) return "Hoy";
  if (key === dayKey(new Date(now.getTime() - 86_400_000))) return "Ayer";
  const s = d.toLocaleDateString("es-CL", { timeZone: TZ, weekday: "long", day: "numeric", month: "long" });
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export default async function EnviadasPage({ searchParams }: { searchParams: Promise<{ ver?: string; q?: string; antes?: string }> }) {
  const user = await requireUser("/radar/enviadas");
  const { ver, q, antes } = await searchParams;
  const view = SENT_VIEWS.find((v) => v === ver) ?? "todas";
  const query = (typeof q === "string" ? q : "").trim().slice(0, 60) || undefined;
  const at = typeof antes === "string" ? new Date(antes) : undefined;
  const before = at && !Number.isNaN(at.getTime()) ? at : undefined;
  const { deals, counts, next } = await getSentDeals(user.id, { view, q: query, before });

  const href = (o: { view?: SentView; before?: Date }) => {
    const p = new URLSearchParams();
    if (o.view && o.view !== "todas") p.set("ver", o.view);
    if (query) p.set("q", query);
    if (o.before) p.set("antes", o.before.toISOString());
    const s = p.toString();
    return s ? `/radar/enviadas?${s}` : "/radar/enviadas";
  };

  const days: { key: string; label: string; deals: SentDeal[] }[] = [];
  for (const d of deals) {
    const key = dayKey(d.sentAt);
    if (days.at(-1)?.key !== key) days.push({ key, label: dayLabel(d.sentAt), deals: [] });
    days.at(-1)!.deals.push(d);
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Ofertas enviadas"
        description="Todo lo que el bot te mandó por Telegram. Los precios son los del momento del aviso: pueden haber cambiado."
      />
      <RadarTabs current="enviadas" />

      <Form action="/radar/enviadas" className="flex gap-2" role="search">
        {view !== "todas" && <input type="hidden" name="ver" value={view} />}
        <label htmlFor="q" className="sr-only">
          Buscar en las ofertas enviadas
        </label>
        <Input id="q" name="q" type="search" defaultValue={query} placeholder="Producto, tienda o canal" autoComplete="off" />
        <Button type="submit" variant="outline">
          <Search aria-hidden />
          Buscar
        </Button>
      </Form>

      <nav aria-label="Filtrar ofertas enviadas" className="flex flex-wrap gap-1.5">
        {SENT_VIEWS.map((v) => (
          <Link
            key={v}
            href={href({ view: v })}
            prefetch={false}
            aria-current={view === v ? "page" : undefined}
            className={cn(
              "inline-flex h-8 items-center rounded-full border px-3 text-xs font-medium transition-colors focus-visible:ring-4 focus-visible:ring-ring/15 focus-visible:outline-none",
              view === v ? "border-brand bg-brand/10 text-brand" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {VIEW_LABEL[v]} ({counts[v]})
          </Link>
        ))}
      </nav>

      {!deals.length ? (
        <EmptyState
          icon={Send}
          title={query ? "Ninguna oferta con esa búsqueda" : view === "sirven" ? "Todavía no marcas ninguna" : "Todavía no hay ofertas aquí"}
          description={
            query
              ? "Prueba con otra palabra o borra la búsqueda."
              : view === "sirven"
                ? "Toca 👍 en una oferta, aquí o en Telegram, para guardarla en esta lista."
                : "Cuando el bot te mande una oferta por Telegram, quedará guardada aquí."
          }
        />
      ) : (
        days.map((day) => (
          <section key={day.key} aria-labelledby={`dia-${day.key}`} className="flex flex-col gap-3">
            <h2 id={`dia-${day.key}`} className="text-sm font-semibold tracking-wide text-muted-foreground uppercase">
              {day.label}
            </h2>
            <ul className="grid grid-cols-[minmax(0,1fr)] gap-3 md:grid-cols-2">
              {day.deals.map((d) => (
                <DealItem key={d.id} d={d} />
              ))}
            </ul>
          </section>
        ))
      )}

      {(next || before) && (
        <nav aria-label="Más ofertas" className="flex flex-wrap justify-center gap-2">
          {before && (
            <Button asChild variant="ghost">
              <Link href={href({ view })} prefetch={false}>
                Volver a las más nuevas
              </Link>
            </Button>
          )}
          {next && (
            <Button asChild variant="outline">
              <Link href={href({ view, before: next })} prefetch={false}>
                Ver más antiguas
              </Link>
            </Button>
          )}
        </nav>
      )}
    </div>
  );
}

function DealItem({ d }: { d: SentDeal }) {
  return (
    <li className="flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-soft">
      <p className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
        <span className="flex min-w-0 items-center gap-1.5">
          <MessagesSquare aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate">{d.channelTitle}</span>
        </span>
        <time dateTime={d.sentAt.toISOString()} className="tabular shrink-0">
          {time(d.sentAt)}
        </time>
      </p>

      <div>
        <h3 className="line-clamp-2 font-medium [overflow-wrap:anywhere]">{d.title}</h3>
        {(d.now != null || d.pct != null) && (
          <p className="mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-1">
            {d.now != null && <span className={cn("tabular text-xl font-semibold tracking-tight", d.soldOut && "text-muted-foreground line-through")}>{formatCLP(d.now)}</span>}
            {d.before != null && (
              <span className="tabular text-sm text-muted-foreground">
                <span className="sr-only">Antes </span>
                <s>{formatCLP(d.before)}</s>
              </span>
            )}
            {d.pct != null && (
              <Badge variant="deal" className="tabular self-center">
                −{d.pct}%
              </Badge>
            )}
          </p>
        )}
      </div>

      {(d.soldOut || d.followed || d.coupons.length > 0) && (
        <div className="flex flex-wrap items-center gap-1.5">
          {d.soldOut && <Badge variant="danger">Agotada</Badge>}
          {d.followed && <Badge variant="brand">Lo sigues</Badge>}
          {d.coupons.map((c) => (
            <span key={c} className="flex items-center gap-1.5">
              <code className="rounded-md bg-muted px-2 py-1 text-xs font-semibold break-all">{c}</code>
              <CopyCodeButton code={c} />
            </span>
          ))}
        </div>
      )}
      {d.why.length > 0 && <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">Por qué: {d.why.join(", ")}</p>}

      <footer className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t pt-3">
        <span className="flex flex-wrap items-center gap-2">
          {d.buyUrl && (
            <Button asChild size="sm">
              <a href={d.buyUrl} target="_blank" rel="noopener noreferrer">
                <ShoppingCart aria-hidden />
                {d.store ? `Ver en ${d.store}` : "Ver oferta"}
                <span className="sr-only"> (se abre en otra pestaña)</span>
              </a>
            </Button>
          )}
          {d.trackUrl && <TrackLinkButton url={d.trackUrl} />}
        </span>
        {/* En celular ocupa la fila completa: mensaje a la izquierda, votos a la derecha. */}
        <span className="flex grow items-center justify-between gap-3 sm:grow-0">
          {d.messageUrl && (
            <a href={d.messageUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
              Mensaje <ExternalLink aria-hidden className="size-3" />
            </a>
          )}
          <DealVote postId={d.id} vote={d.vote} title={d.title} />
        </span>
      </footer>
    </li>
  );
}
