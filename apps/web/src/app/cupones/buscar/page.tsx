import { chileToday, cleanBenefit, couponSite, formatCLP, huntPlaces, huntStoreName, huntSummary, isBankPage, isConfirmed, looseBins, mergeHunt, mergePromos, splitCoupons, splitServices, type HuntCoupon, type HuntItem, type HuntPromo, type HuntSummary } from "@rastreador/core";
import { getHunt, listHunts, type HuntLogLine, type HuntPart } from "@rastreador/db/coupon-hunt";
import { Check, CircleCheck, CircleHelp, ExternalLink, History, Loader2, SearchX, X } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { CopyCodeButton } from "@/components/copy-code-button";
import { Button } from "@/components/ui/button";
import { BinChecker } from "@/components/bin-checker";
import { CouponHuntForm, HuntAutoRefresh } from "@/components/coupon-hunt-forms";
import { HuntList, HuntRows, type HuntRow } from "@/components/hunt-list";
import { CouponTabs } from "@/components/coupon-tabs";
import { PageHeader } from "@/components/page-header";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/supabase/server";
import { timeAgo } from "@/lib/time";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Buscador de cupones" };
// La parte de internet corre después de responder (after) y necesita este tiempo.
export const maxDuration = 60;

export default async function BuscarCuponesPage({ searchParams }: { searchParams: Promise<{ id?: string }> }) {
  const user = await requireUser("/cupones/buscar");
  const { id } = await searchParams;
  const [hunt, history] = await Promise.all([id ? getHunt(db(), user.id, id) : undefined, listHunts(db(), user.id, 8)]);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Cupones"
        description="Escribe una tienda y buscamos sus códigos y descuentos con tarjeta en internet, en tu Radar y en Telegram."
      />
      <CouponTabs current="buscar" />
      <CouponHuntForm defaultStore={hunt?.store ?? ""} />
      {hunt ? <HuntResults hunt={hunt} /> : <HowItWorks />}
      {history.length > 0 && (
        <section aria-labelledby="hunt-history" className="flex flex-col gap-2">
          <h2 id="hunt-history" className="flex items-center gap-1.5 text-sm font-medium text-muted-foreground">
            <History aria-hidden className="size-4" />
            Búsquedas recientes
          </h2>
          <ul className="flex flex-wrap gap-1.5">
            {history.map((h) => (
              <li key={h.id}>
                <Link
                  href={`/cupones/buscar?id=${h.id}`}
                  aria-current={h.id === hunt?.id ? "page" : undefined}
                  className={cn(
                    "inline-flex rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                    h.id === hunt?.id ? "border-brand bg-brand/10 text-brand" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {[huntStoreName(h.store ?? "", []), h.extra].filter(Boolean).join(" · ") || "Todas"} · {timeAgo(h.createdAt)}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function HowItWorks() {
  const steps = [
    ["Internet", "Varias búsquedas a la vez con IA: sitio y bases legales de la tienda, Instagram, TikTok, Facebook, X, YouTube, Reddit y foros, bancos y billeteras, Telegram público y sitios de cupones."],
    ["Tarjetas y bancos", "Campañas vigentes o que vienen: descuentos pagando con cierta tarjeta, días con descuento, cuotas sin interés y cashback, desde las páginas de beneficios de bancos y billeteras."],
    ["Revisión", "Una segunda vuelta busca cada código encontrado para ver si alguien dice que funcionó o que expiró."],
    ["Tu Radar", "Los códigos que aparecieron en todos los canales y grupos del Radar en los últimos 30 días."],
    ["Telegram", "La cuenta dedicada busca en sus chats y en canales públicos de cupones (sin unirse). Tarda unos minutos."],
  ];
  return (
    <ol className="grid gap-3 sm:grid-cols-2">
      {steps.map(([t, d], i) => (
        <li key={t} className="rounded-xl border bg-card p-4">
          <p className="text-sm font-medium">
            {i + 1}. {t}
          </p>
          <p className="mt-1 text-sm text-muted-foreground">{d}</p>
        </li>
      ))}
      <li className="text-xs text-muted-foreground sm:col-span-2">
        Ningún buscador puede asegurar que un código funciona sin probarlo al pagar: la confianza sale de la fecha, de cuántas fuentes lo repiten y de lo que comenta la gente.
      </li>
    </ol>
  );
}

type Hunt = NonNullable<Awaited<ReturnType<typeof getHunt>>>;

function HuntResults({ hunt }: { hunt: Hunt }) {
  const items = hunt.candidates as HuntItem[];
  const coupons = mergeHunt(items, chileToday());
  const { usable: promos, services } = splitServices(mergePromos(items, chileToday()), hunt.extra ?? "");
  const numbers = looseBins(items);
  const places = huntPlaces((hunt.log as HuntLogLine[]) ?? []);
  const livePromos = promos.filter((p) => p.status !== "vencida");
  const deadPromos = promos.filter((p) => p.status === "vencida");
  const web = hunt.webStatus as HuntPart;
  const tg = hunt.telegramStatus as HuntPart;
  const running = (s: HuntPart) => s === "pending" || s === "running";
  const active = (running(web) || running(tg)) && Date.now() - hunt.createdAt.getTime() < 3 * 3_600_000;
  const codes = splitCoupons(coupons);
  const solid = livePromos.filter((p) => p.status !== "dudosa");
  const dead = coupons.filter((c) => c.status === "vencido");
  const store = huntStoreName(hunt.store ?? "", items);
  const site = couponSite(store);
  const summary = huntSummary(items, store, chileToday(), active, hunt.extra ?? "");
  // Sin tienda en la búsqueda, cada línea dice de cuál es.
  const coupon = (c: HuntCoupon) => couponRow(c, !store);
  const promo = (p: HuntPromo) => promoRow(p, !store);
  const failed = [web === "error" || web === "skipped" ? "internet" : "", tg === "error" || tg === "skipped" ? "Telegram" : ""].filter(Boolean);

  return (
    <section aria-labelledby="hunt-title" className="flex flex-col gap-5">
      <HuntAutoRefresh active={active} />
      <SummaryCard summary={summary} store={store} extra={hunt.extra ?? ""} when={timeAgo(hunt.createdAt)} active={active} waitingTelegram={running(tg)} failed={active ? [] : failed} />

      <HuntList
        title="Prueba primero estos códigos"
        hint="Son los más recientes, los más repetidos o los que a alguien le funcionaron."
        best={codes.best.map(coupon)}
        rest={codes.rest.map(coupon)}
        restTitle={codes.best.length ? "Más códigos" : "Códigos dudosos"}
        placeholder="Ej: moda, 20%, belleza"
      />
      <HuntList
        title="Descuentos con tarjeta"
        hint="“Del banco” se leyó en su propia página. Los demás, confírmalos antes de pagar."
        best={solid.map(promo)}
        rest={livePromos.filter((p) => p.status === "dudosa").map(promo)}
        restTitle="Descuentos con tarjeta dudosos"
        placeholder="Ej: BCI, Mach, 20%"
      />
      {services.some((p) => p.status !== "vencida") && (
        <details className="rounded-xl border bg-muted/40 p-3">
          <summary className="cursor-pointer text-sm font-medium">
            Solo para servicios ({services.filter((p) => p.status !== "vencida").length}) <span className="font-normal text-muted-foreground">· no sirven para comprar “{hunt.extra}”</span>
          </summary>
          <div className="mt-3">
            <HuntRows rows={services.filter((p) => p.status !== "vencida").map(promo)} />
          </div>
        </details>
      )}
      {livePromos.some((p) => p.bins.length) && (
        <BinChecker
          title="Tarjetas que sirven para estos descuentos"
          items={livePromos.flatMap((p) => p.bins.map((bin) => ({ bin, bank: p.bank, store: p.store, benefit: p.benefit, seen: p.lastSeen ? fmtDay(p.lastSeen) : undefined, url: p.sources[0]?.url })))}
        />
      )}
      {dead.length + deadPromos.length > 0 && (
        <details className="rounded-xl border bg-muted/40 p-3">
          <summary className="cursor-pointer text-sm font-medium">Vencidos o que ya no funcionan ({dead.length + deadPromos.length})</summary>
          <div className="mt-3">
            <HuntRows rows={[...dead.map(coupon), ...deadPromos.map(promo)]} />
          </div>
        </details>
      )}
      {numbers.length > 0 && <LooseBins groups={numbers} store={store} total={summary.numbers} />}
      {places.length > 0 && (
        <details className="rounded-xl border bg-muted/40 p-3">
          <summary className="cursor-pointer text-sm font-medium">Dónde buscamos ({places.length} lugares)</summary>
          <ul className="mt-3 flex flex-col gap-1.5 text-sm text-muted-foreground">
            {places.map((p) => (
              <li key={p.place} className="flex items-start gap-2">
                {p.ok ? <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-deal" /> : <X aria-hidden className="mt-0.5 size-4 shrink-0 text-caution" />}
                <span>
                  {p.place}
                  {!p.ok && " (no se pudo revisar)"}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button asChild variant="outline" size="sm">
          <a href={site.url} target="_blank" rel="noopener noreferrer">
            {site.exact ? `Cupones de ${store} en ${site.name}` : `Buscar en ${site.name}`}
            <ExternalLink aria-hidden />
          </a>
        </Button>
        <p className="text-xs text-muted-foreground">Otro sitio de cupones, se abre en otra pestaña.</p>
      </div>
    </section>
  );
}

/** Lo primero que se lee: si hay descuentos o no. */
function SummaryCard({
  summary: s,
  store,
  extra,
  when,
  active,
  waitingTelegram,
  failed,
}: {
  summary: HuntSummary;
  store: string;
  extra: string;
  when: string;
  active: boolean;
  waitingTelegram: boolean;
  failed: string[];
}) {
  const Icon = { found: CircleCheck, maybe: CircleHelp, none: SearchX, searching: Loader2 }[s.tone];
  const rows = [
    ["Códigos", s.codes],
    ["Descuentos con tarjeta", s.cards],
  ];
  return (
    <div className="flex flex-col gap-3 rounded-2xl border bg-card p-4 shadow-soft sm:p-5">
      <div className="flex items-start gap-3" role="status">
        <Icon aria-hidden className={cn("mt-0.5 size-6 shrink-0", s.tone === "found" ? "text-deal" : "text-muted-foreground", s.tone === "searching" && "animate-spin motion-reduce:animate-none")} />
        <div className="min-w-0">
          <h2 id="hunt-title" className="text-lg leading-snug font-semibold">
            {s.title}
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {extra && `Buscaste “${extra}” · `}Búsqueda {when}
          </p>
        </div>
      </div>
      <dl className="divide-y border-t text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="flex flex-wrap justify-between gap-x-4 gap-y-0.5 py-2">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="font-medium">{v}</dd>
          </div>
        ))}
      </dl>
      {active && (
        <p className="text-sm text-muted-foreground">
          {waitingTelegram ? "Seguimos buscando; la parte de Telegram puede tardar unos minutos." : "Seguimos buscando en internet."} Esta página se actualiza sola.
        </p>
      )}
      {failed.length > 0 && <p className="text-sm text-caution">No pudimos revisar {failed.join(" ni ")}, así que puede faltar algo. Prueba buscar de nuevo más tarde.</p>}
      {!active && !failed.length && s.tone === "none" && (
        <p className="text-sm text-muted-foreground">{store ? `Si ${store} publica uno nuevo, vuelve a buscar para encontrarlo.` : "Prueba escribiendo una tienda."}</p>
      )}
    </div>
  );
}

/** Números sueltos: cerrado y al final, porque no son un descuento de la tienda buscada. */
function LooseBins({ groups, store, total }: { groups: ReturnType<typeof looseBins>; store: string; total: number }) {
  return (
    <details className="rounded-xl border bg-muted/40 p-3">
      <summary className="cursor-pointer text-sm font-medium">
        Números de tarjetas de tus grupos ({total}){store && <span className="font-normal text-muted-foreground"> · no son de {store}</span>}
      </summary>
      <p className="mt-2 mb-3 text-sm text-muted-foreground">
        Son los 6 primeros dígitos de tarjetas que la gente comparte. Ningún mensaje dice que den descuento {store ? `en ${store}` : "en una tienda en particular"}. Sirven solo si al pagar te piden esos dígitos para aplicar un descuento de banco.
      </p>
      <ul className="divide-y rounded-xl border bg-card shadow-soft">
        {groups.map((g) => (
          <li key={g.bank ?? ""} className="flex flex-col gap-1 px-4 py-2 sm:flex-row sm:items-start sm:gap-4">
            <span className="shrink-0 text-sm font-medium sm:w-48 sm:py-2">{g.bank ?? "Banco sin identificar"}</span>
            <ul className="flex min-w-0 flex-1 flex-col">
              {g.bins.map((b) => (
                <li key={b.bin} className="flex min-h-10 items-center gap-3 text-xs text-muted-foreground">
                  <span className="shrink-0 font-mono text-sm font-semibold tracking-wider text-foreground">
                    {b.bin.slice(0, 4)} {b.bin.slice(4)}
                  </span>
                  <span className="min-w-0 flex-1">
                    {[b.sharedFor && `compartido para ${b.sharedFor}`, b.date && fmtDay(b.date)].filter(Boolean).join(" · ")}
                    {b.url && (
                      <>
                        {" "}
                        <a href={b.url} target="_blank" rel="noopener noreferrer nofollow" aria-label={`Ver el mensaje de ${b.bin}`} className="underline underline-offset-4 hover:text-foreground">
                          Ver mensaje
                        </a>
                      </>
                    )}
                  </span>
                  <CopyCodeButton code={b.bin} compact />
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </details>
  );
}

const fmtDay = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("es-CL", { day: "numeric", month: "short" });

const seenOf = (reasons: string[]) => reasons.find((r) => r.startsWith("visto"))?.replace("visto ", "");

function couponRow(c: HuntCoupon, withStore: boolean): HuntRow {
  const benefit = cleanBenefit(c.benefit);
  const min = c.minPurchase != null && !benefit?.includes(formatCLP(c.minPurchase)) ? `mínimo ${formatCLP(c.minPurchase)}` : undefined;
  return {
    key: `${c.code}|${c.store ?? ""}`,
    lead: c.code,
    code: true,
    text: [withStore && c.store, benefit ?? "Monto no indicado", min].filter(Boolean).join(" · "),
    seen: seenOf(c.reasons),
    badge:
      c.status === "vencido"
        ? { text: c.validUntil ? `Venció ${fmtDay(c.validUntil)}` : "No funciona", variant: "danger" }
        : isConfirmed(c)
          ? { text: "Confirmado", variant: "deal" }
          : c.status === "dudoso"
            ? { text: "Dudoso", variant: "outline" }
            : undefined,
    conditions: [c.conditions, c.validUntil && c.status !== "vencido" && `Hasta el ${fmtDay(c.validUntil)}`].filter(Boolean).join(" · ") || undefined,
    reasons: c.reasons,
    quote: c.sources.find((s) => s.quote)?.quote,
    sources: c.sources,
  };
}

function promoRow(p: HuntPromo, withStore: boolean): HuntRow {
  const dates = [p.validFrom && `Desde el ${fmtDay(p.validFrom)}`, p.validUntil && `hasta el ${fmtDay(p.validUntil)}`].filter(Boolean).join(" ");
  return {
    key: [p.bank, p.store, p.benefit].join("|"),
    lead: p.bank,
    code: false,
    text: [withStore && p.store, p.benefit].filter(Boolean).join(" · "),
    note: p.applies ?? (/%|\$/.test(p.benefit) ? "No dice en qué aplica" : undefined),
    detail: p.detail,
    seen: seenOf(p.reasons),
    badge:
      p.status === "vencida"
        ? { text: p.validUntil ? `Venció ${fmtDay(p.validUntil)}` : "Vencido", variant: "danger" }
        : p.status === "proxima"
          ? { text: "Próximamente", variant: "brand" }
          : p.status === "dudosa"
            ? { text: "Dudoso", variant: "outline" }
            : p.sources.some(isBankPage)
              ? { text: "Del banco", variant: "deal" }
              : undefined,
    conditions: [p.card, p.conditions, dates && dates.charAt(0).toUpperCase() + dates.slice(1)].filter(Boolean).join(" · ") || undefined,
    bins: p.bins,
    reasons: p.reasons,
    quote: p.sources.find((s) => s.quote)?.quote,
    sources: p.sources,
  };
}
