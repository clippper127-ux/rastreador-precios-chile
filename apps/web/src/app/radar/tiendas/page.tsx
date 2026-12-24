import { formatCLP } from "@rastreador/core";
import { ExternalLink, Pin, Store, TrendingDown, TriangleAlert } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { RadarTabs } from "@/components/radar-tabs";
import { Badge } from "@/components/ui/badge";
import { DEAL_SORTS, getPinned, getStoreDeals, type DealSort, type StoreDeal } from "@/lib/store-deals";
import { requireUser } from "@/lib/supabase/server";
import { timeAgo } from "@/lib/time";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Ofertas por tienda" };

const SORT_LABEL: Record<DealSort, string> = { nuevas: "Más nuevas", baratas: "Más baratas que antes", descuento: "Mayor descuento" };

export default async function TiendasPage({ searchParams }: { searchParams: Promise<{ tienda?: string; orden?: string }> }) {
  const user = await requireUser("/radar/tiendas");
  const { tienda, orden } = await searchParams;
  const store = (typeof tienda === "string" ? tienda : "").slice(0, 60);
  const sort = DEAL_SORTS.find((s) => s === orden) ?? "nuevas";
  const [{ stores, deals }, pinned] = await Promise.all([getStoreDeals(user.id, store, sort), getPinned(user.id)]);
  const href = (o: { store?: string; sort?: DealSort }) => {
    const p = new URLSearchParams();
    const s = o.store ?? store;
    const by = o.sort ?? sort;
    if (s) p.set("tienda", s);
    if (by !== "nuevas") p.set("orden", by);
    return p.size ? `/radar/tiendas?${p}` : "/radar/tiendas";
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Ofertas por tienda" description="Lo que publicaron tus canales y grupos en las últimas 24 horas, sin repetidos." />
      <RadarTabs current="tiendas" />

      {pinned.length > 0 && (
        <details className="rounded-xl border bg-card p-4 shadow-soft">
          <summary className="flex cursor-pointer items-center gap-1.5 text-sm font-medium">
            <Pin aria-hidden className="size-4" />
            Mensajes fijados en tus grupos ({pinned.length})
          </summary>
          <ul className="mt-3 flex flex-col divide-y">
            {pinned.map((p) => (
              <li key={p.id} className="flex flex-col gap-1 py-3 text-sm">
                <p className="line-clamp-4 whitespace-pre-line [overflow-wrap:anywhere]">{p.text}</p>
                <p className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span className="min-w-0 truncate">
                    {timeAgo(p.postedAt)} · {p.channel}
                  </span>
                  {p.url && (
                    <a href={p.url} target="_blank" rel="noopener noreferrer" className="inline-flex shrink-0 items-center gap-1 hover:text-foreground">
                      Ver mensaje <ExternalLink aria-hidden className="size-3" />
                    </a>
                  )}
                </p>
              </li>
            ))}
          </ul>
        </details>
      )}

      {stores.length > 0 && (
        <nav aria-label="Elegir tienda" className="flex flex-wrap gap-1.5">
          <Chip href={href({ store: "" })} active={!store} label="Todas" />
          {stores.map((s) => (
            <Chip key={s.name} href={href({ store: s.name })} active={store === s.name} label={`${s.name} (${s.count})`} />
          ))}
        </nav>
      )}
      {deals.length > 0 && (
        <nav aria-label="Ordenar" className="flex flex-wrap items-center gap-1.5">
          <span className="text-sm text-muted-foreground">Orden:</span>
          {DEAL_SORTS.map((s) => (
            <Chip key={s} href={href({ sort: s })} active={sort === s} label={SORT_LABEL[s]} />
          ))}
        </nav>
      )}

      {!deals.length ? (
        <EmptyState
          icon={Store}
          title={store ? `Sin ofertas de ${store} hoy` : "Sin ofertas en las últimas 24 horas"}
          description="Aparecen solas cuando tus canales y grupos publican un producto con precio."
        />
      ) : (
        <ul className="grid grid-cols-[minmax(0,1fr)] gap-3 md:grid-cols-2">
          {deals.map((d) => (
            <DealRow key={d.id} d={d} />
          ))}
        </ul>
      )}
    </div>
  );
}

function Chip({ href, active, label }: { href: string; active: boolean; label: string }) {
  return (
    <Link
      href={href}
      prefetch={false}
      aria-current={active ? "page" : undefined}
      className={cn(
        "inline-flex h-8 max-w-full items-center truncate rounded-full border px-3 text-xs font-medium transition-colors",
        active ? "border-brand bg-brand/10 text-brand" : "text-muted-foreground hover:text-foreground",
      )}
    >
      {label}
    </Link>
  );
}

function DealRow({ d }: { d: StoreDeal }) {
  const pct = d.before && d.before > d.price ? Math.round((1 - d.price / d.before) * 100) : 0;
  const known = d.best != null && d.bestDays >= 2;
  const better = known && d.price < d.best! * 0.99;
  const worse = known && d.price > d.best! * 1.01;
  return (
    <li className="flex flex-col gap-2 rounded-xl border bg-card p-4 shadow-soft">
      <p className="line-clamp-2 leading-snug font-medium [overflow-wrap:anywhere]">{d.title}</p>
      <p className="flex flex-wrap items-baseline gap-x-2">
        <span className="tabular text-lg font-semibold">{formatCLP(d.price)}</span>
        {pct > 0 && (
          <span className="tabular text-sm text-muted-foreground">
            <s>{formatCLP(d.before!)}</s> −{pct}%
          </span>
        )}
      </p>
      {(better || worse) && (
        <Badge variant={better ? "deal" : "caution"} className="max-w-full whitespace-normal">
          {better ? <TrendingDown aria-hidden /> : <TriangleAlert aria-hidden />}
          {better ? `Más barato que antes: lo mejor era ${formatCLP(d.best!)}` : `Ya estuvo a ${formatCLP(d.best!)}`}
        </Badge>
      )}
      <p className="mt-auto flex items-center justify-between gap-2 border-t pt-3 text-xs text-muted-foreground">
        <span className="min-w-0 truncate">
          {[d.store, timeAgo(d.postedAt), d.times > 1 ? `publicada ${d.times} veces` : d.channel].filter(Boolean).join(" · ")}
        </span>
        {d.url && (
          <a href={d.url} target="_blank" rel="noopener noreferrer" className="inline-flex shrink-0 items-center gap-1 font-medium text-brand hover:underline">
            Ver oferta <ExternalLink aria-hidden className="size-3" />
          </a>
        )}
      </p>
    </li>
  );
}
