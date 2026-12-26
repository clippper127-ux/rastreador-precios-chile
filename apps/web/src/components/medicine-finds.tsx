"use client";

import { AHUMADA, chileDate, FONASA_URL, formatCLP, type BannerDeal } from "@rastreador/core";
import { ExternalLink, Loader2 } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { MedicineFinds as Finds } from "@/app/api/remedios/descuentos/route";
import { PharmacyLogo } from "@/components/pharmacy-logo";
import { timeAgo } from "@/lib/time";
import { cn } from "@/lib/utils";

const DAYS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const list = (x: string[]) => (x.length < 2 ? (x[0] ?? "") : `${x.slice(0, -1).join(", ")} y ${x.at(-1)}`);
const date = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("es-CL", { day: "numeric", month: "long", ...(d.slice(0, 4) !== chileDate().slice(0, 4) && { year: "numeric" }), timeZone: "UTC" });

const FRONT: Record<string, { name: string; url: string }> = {
  ahumada: { name: "Ahumada", url: `${AHUMADA}/` },
  cruzverde: { name: "Cruz Verde", url: "https://www.cruzverde.cl/club/" },
  salcobrand: { name: "Salcobrand", url: "https://salcobrand.cl/" },
};

function whenText(b: BannerDeal) {
  const days = b.days.length ? `Todos los ${list(b.days.map((d) => DAYS[d]!))}` : "";
  const dates = b.until ? `hasta el ${date(b.until)}` : b.from ? `desde el ${date(b.from)}` : "";
  return upper([days, dates].filter(Boolean).join(", ") || "Sin fecha de término publicada");
}

/** Descuentos encontrados para el remedio buscado. Se cargan aparte: los precios no esperan por esto. */
export function MedicineFinds({ query }: { query: string }) {
  const [finds, setFinds] = useState<Finds | "error" | null>(null);
  useEffect(() => {
    const stop = new AbortController();
    fetch("/api/remedios/descuentos", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query }), signal: stop.signal })
      .then((r) => (r.ok ? (r.json() as Promise<Finds>) : Promise.reject(new Error())))
      .then(setFinds)
      .catch(() => {
        if (!stop.signal.aborted) setFinds("error");
      });
    return () => stop.abort();
  }, [query]);

  const some = finds && finds !== "error" && finds.fonasa.length + finds.fronts.length + finds.offers.length + finds.tips.length > 0;
  return (
    <section aria-labelledby="para-este" className="flex flex-col gap-4 rounded-xl border bg-card p-4 shadow-soft">
      <h2 id="para-este" className="font-medium">
        Descuentos para “{query}”
      </h2>
      {!finds && (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 aria-hidden className="size-4 animate-spin" /> Buscando en las farmacias y en tus canales de Telegram…
        </p>
      )}
      {finds === "error" && <p className="text-sm text-muted-foreground">No pude buscar descuentos ahora. Los precios de arriba no cambian.</p>}
      {finds && finds !== "error" && (
        <>
          {!some && <p className="text-sm text-muted-foreground">No encontré descuentos ahora. Revisa los de tu banco más abajo.</p>}
          {finds.fonasa.length > 0 && (
            <Block store="ahumada" title="Con Fonasa en Ahumada" note="Precio de los lunes y jueves." href={FONASA_URL} link="Ver la lista de Ahumada">
              <Rows
                items={finds.fonasa.map((f) => ({ key: f.url, href: f.url, title: f.title, price: f.price, before: f.before }))}
                first={3}
              />
            </Block>
          )}
          {finds.fronts.map(({ pharmacy, deals }) => (
            <Block key={pharmacy} store={pharmacy} title={`Publicado por ${FRONT[pharmacy]?.name ?? pharmacy}`} note="Leído de su página, en parte con IA: confirma antes de comprar." href={FRONT[pharmacy]?.url} link="Ver su página">
              <Fold items={deals.map(dealRow)} first={3} />
            </Block>
          ))}
          {finds.offers.length > 0 && (
            <Block title="Publicado en tus canales de Telegram" note="Últimas 2 semanas. El precio puede haber cambiado.">
              <Rows
                items={finds.offers.map((o) => ({ key: `${o.at}${o.text}`, href: o.url, title: o.text, price: o.price, before: o.before, sub: [o.store, timeAgo(o.at)].filter(Boolean).join(" · ") }))}
                first={5}
              />
            </Block>
          )}
          {finds.tips.length > 0 && (
            <Block title="Comentarios sobre farmacias" note="De tus grupos, esta semana. No están confirmados.">
              <Rows items={finds.tips.map((o) => ({ key: `${o.at}${o.text}`, href: o.url, title: o.text, sub: [o.channel, timeAgo(o.at)].filter(Boolean).join(" · ") }))} first={4} />
            </Block>
          )}
          {finds.missing.length > 0 && <p className="text-xs text-muted-foreground">No pude revisar {list(finds.missing)} en este momento.</p>}
        </>
      )}
    </section>
  );
}

function Block({ title, store, note, href, link, children }: { title: string; store?: string; note: string; href?: string; link?: string; children: ReactNode }) {
  return (
    <div>
      <div className="flex items-start gap-3">
        {store && <PharmacyLogo store={store} />}
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-medium">{title}</h3>
          <p className="text-xs text-muted-foreground">
            {note}{" "}
            {href && (
              <a href={href} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-foreground">
                {link}
              </a>
            )}
          </p>
        </div>
      </div>
      {children}
    </div>
  );
}

interface Item {
  key: string;
  href?: string;
  title: string;
  sub?: string;
  price?: number;
  before?: number;
}

const Rows = ({ items, first }: { items: Item[]; first: number }) => <Fold items={items.map(row)} first={first} />;

/** Las primeras filas a la vista; el resto, plegado. */
function Fold({ items, first }: { items: ReactNode[]; first: number }) {
  const rest = items.slice(first);
  return (
    <>
      <ul className="flex flex-col divide-y">{items.slice(0, first)}</ul>
      {rest.length > 0 && (
        <details className="border-t pt-3">
          <summary className="cursor-pointer text-sm text-muted-foreground hover:text-foreground">Ver {rest.length} más</summary>
          <ul className="mt-1 flex flex-col divide-y">{rest}</ul>
        </details>
      )}
    </>
  );
}

const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function dealRow(b: Finds["fronts"][number]["deals"][number]) {
  return (
    <li key={`${b.who}${b.percent}${b.days.join()}`} className="flex gap-3 py-2.5 text-sm">
      <span className={cn("tabular w-14 shrink-0 font-semibold", b.when === "today" ? "text-deal" : "text-muted-foreground")}>
        {b.upTo && <span className="block text-xs font-normal">Hasta</span>}
        {b.percent ? `${b.percent}%` : "Dcto."}
      </span>
      <span className="min-w-0 flex-1">
        <span className="font-medium">{b.who ? `Con ${b.who}` : "Para todos"}</span>
        {b.when === "today" && <span className="ml-1.5 rounded-full bg-deal-soft px-2 py-0.5 text-xs font-medium text-deal">Vale hoy</span>}
        <span className="block text-xs text-muted-foreground">
          {upper(b.on)}
          {b.where ? ` · ${b.where}` : ""}
        </span>
        <span className="block text-xs text-muted-foreground">{whenText(b)}</span>
      </span>
    </li>
  );
}

function row(i: Item) {
  const body = (
    <>
      <span className="min-w-0 flex-1">
        <span className="[overflow-wrap:anywhere]">{i.title}</span>
        {i.sub && <span className="block text-xs text-muted-foreground">{i.sub}</span>}
      </span>
      {i.price != null && (
        <span className="shrink-0 text-right">
          <span className="tabular block font-semibold text-deal">{formatCLP(i.price)}</span>
          {i.before != null && (
            <span className="tabular block text-xs text-muted-foreground">
              <span className="sr-only">Antes </span>
              <s>{formatCLP(i.before)}</s>
            </span>
          )}
        </span>
      )}
      {i.href && <ExternalLink aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
    </>
  );
  const cls = "flex min-h-11 items-center gap-3 py-2.5 text-sm";
  return (
    <li key={i.key}>
      {i.href ? (
        <a href={i.href} target="_blank" rel="noopener noreferrer" className={cn(cls, "hover:text-brand")}>
          {body}
        </a>
      ) : (
        <div className={cls}>{body}</div>
      )}
    </li>
  );
}
