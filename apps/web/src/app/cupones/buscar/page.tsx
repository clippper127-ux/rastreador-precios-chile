import { chileToday, couponSite, formatCLP, HUNT_KIND_LABEL, huntPlaces, huntStoreName, huntSummary, looseBins, mergeHunt, mergePromos, type HuntCoupon, type HuntItem, type HuntPromo, type HuntSource, type HuntSummary } from "@rastreador/core";
import { getHunt, listHunts, type HuntLogLine, type HuntPart } from "@rastreador/db/coupon-hunt";
import { CalendarRange, Check, CircleCheck, CircleHelp, CreditCard, ExternalLink, History, Loader2, SearchX, ShieldCheck, ThumbsDown, ThumbsUp, X } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { CopyCodeButton } from "@/components/copy-code-button";
import { Button } from "@/components/ui/button";
import { BinChecker } from "@/components/bin-checker";
import { CouponHuntForm, HuntAutoRefresh } from "@/components/coupon-hunt-forms";
import { CouponTabs } from "@/components/coupon-tabs";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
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
  const promos = mergePromos(items, chileToday());
  const numbers = looseBins(items);
  const places = huntPlaces((hunt.log as HuntLogLine[]) ?? []);
  const livePromos = promos.filter((p) => p.status !== "vencida");
  const deadPromos = promos.filter((p) => p.status === "vencida");
  const web = hunt.webStatus as HuntPart;
  const tg = hunt.telegramStatus as HuntPart;
  const running = (s: HuntPart) => s === "pending" || s === "running";
  const active = (running(web) || running(tg)) && Date.now() - hunt.createdAt.getTime() < 3 * 3_600_000;
  const good = coupons.filter((c) => c.status === "vigente");
  const doubtful = coupons.filter((c) => c.status === "dudoso");
  const dead = coupons.filter((c) => c.status === "vencido");
  const store = huntStoreName(hunt.store ?? "", items);
  const site = couponSite(store);
  const summary = huntSummary(items, store, chileToday(), active);
  const failed = [web === "error" || web === "skipped" ? "internet" : "", tg === "error" || tg === "skipped" ? "Telegram" : ""].filter(Boolean);

  return (
    <section aria-labelledby="hunt-title" className="flex flex-col gap-5">
      <HuntAutoRefresh active={active} />
      <SummaryCard summary={summary} store={store} extra={hunt.extra ?? ""} when={timeAgo(hunt.createdAt)} active={active} waitingTelegram={running(tg)} failed={active ? [] : failed} />

      {good.length > 0 && <CouponGroup title="Códigos que probablemente funcionan" coupons={good} />}
      {livePromos.length > 0 && (
        <div className="flex flex-col gap-3">
          <div>
            <h3 className="flex items-center gap-1.5 font-medium">
              <CreditCard aria-hidden className="size-4" />
              Descuentos con tarjeta <span className="text-muted-foreground">({livePromos.length})</span>
            </h3>
            <p className="text-xs text-muted-foreground">Sin código: el descuento se aplica al pagar con ese banco o tarjeta. Revisa días, tope y condiciones en la fuente.</p>
          </div>
          <ul className="grid gap-3 md:grid-cols-2">
            {livePromos.map((p, i) => (
              <PromoCard key={i} p={p} />
            ))}
          </ul>
          {livePromos.some((p) => p.bins.length) && (
            <BinChecker
              title="Tarjetas que sirven para estos descuentos"
              items={livePromos.flatMap((p) =>
                p.bins.map((bin) => ({ bin, bank: p.bank, store: p.store, benefit: p.benefit, seen: p.lastSeen ? fmtDay(p.lastSeen) : undefined, url: p.sources[0]?.url })),
              )}
            />
          )}
        </div>
      )}
      {doubtful.length > 0 && <CouponGroup title="Códigos por confirmar" hint="Poca evidencia: pruébalos, pero no cuentes con ellos." coupons={doubtful} />}
      {dead.length + deadPromos.length > 0 && (
        <details className="rounded-xl border bg-muted/40 p-3">
          <summary className="cursor-pointer text-sm font-medium">Vencidos o que ya no funcionan ({dead.length + deadPromos.length})</summary>
          <ul className="mt-3 grid gap-3 md:grid-cols-2">
            {dead.map((c) => (
              <HuntCard key={`${c.code}|${c.store ?? ""}`} c={c} />
            ))}
            {deadPromos.map((p, i) => (
              <PromoCard key={`p${i}`} p={p} />
            ))}
          </ul>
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

function CouponGroup({ title, hint, coupons }: { title: string; hint?: string; coupons: HuntCoupon[] }) {
  return (
    <div className="flex flex-col gap-3">
      <div>
        <h3 className="font-medium">
          {title} <span className="text-muted-foreground">({coupons.length})</span>
        </h3>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      <ul className="grid gap-3 md:grid-cols-2">
        {coupons.map((c) => (
          <HuntCard key={`${c.code}|${c.store ?? ""}`} c={c} />
        ))}
      </ul>
    </div>
  );
}

const fmtDay = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("es-CL", { day: "numeric", month: "short" });

function HuntCard({ c }: { c: HuntCoupon }) {
  const dead = c.status === "vencido";
  const conf = { alta: "deal", media: "caution", baja: "outline" } as const;
  const quote = c.sources.find((s) => s.quote)?.quote;
  return (
    <li className={cn("flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-soft", dead && "opacity-70")}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className={cn("font-mono text-lg font-semibold tracking-wide break-all", dead && "line-through")}>{c.code}</p>
          <p className="mt-0.5 text-sm">{c.store ? <span className="font-medium">{c.store}</span> : <span className="text-muted-foreground">Tienda no indicada</span>}</p>
        </div>
        {!dead && <CopyCodeButton code={c.code} />}
      </div>
      {c.benefit && <p className="text-sm">{c.benefit}</p>}
      {c.conditions && <p className="text-xs text-muted-foreground">{c.conditions}</p>}
      <div className="flex flex-wrap items-center gap-1.5">
        {!dead && (
          <Badge variant={conf[c.confidence]}>
            <ShieldCheck aria-hidden />
            Confianza {c.confidence}
          </Badge>
        )}
        {c.validUntil && (
          <Badge variant={dead ? "danger" : "outline"} className="tabular">
            {dead ? "Venció" : "Vence"} {fmtDay(c.validUntil)}
          </Badge>
        )}
        {c.minPurchase != null && (
          <Badge variant="outline" className="tabular">
            Compra mínima {formatCLP(c.minPurchase)}
          </Badge>
        )}
      </div>
      {c.reasons.length > 0 && <p className="text-xs text-muted-foreground">{c.reasons.join(" · ")}</p>}
      {quote && <blockquote className="border-l-2 pl-3 text-xs text-muted-foreground italic [overflow-wrap:anywhere]">“{quote}”</blockquote>}
      <Sources sources={c.sources} />
    </li>
  );
}

function Sources({ sources }: { sources: HuntSource[] }) {
  return (
    <footer className="mt-auto border-t pt-3">
      <p className="mb-1.5 text-xs font-medium text-muted-foreground">Fuentes ({sources.length})</p>
      <ul className="flex flex-col gap-1 text-xs">
        {sources.map((s, i) => (
          <li key={i} className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
            {s.works === true ? (
              <ThumbsUp aria-label="dice que funcionó" className="size-3.5 shrink-0 text-deal" />
            ) : s.works === false ? (
              <ThumbsDown aria-label="dice que ya no funciona" className="size-3.5 shrink-0 text-danger" />
            ) : (
              <span aria-hidden className="size-3.5 shrink-0" />
            )}
            <span className="shrink-0">{HUNT_KIND_LABEL[s.kind]}:</span>
            {s.url ? (
              <a href={s.url} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex min-w-0 items-center gap-1 hover:text-foreground">
                <span className="truncate">{s.title}</span>
                <ExternalLink aria-hidden className="size-3 shrink-0" />
              </a>
            ) : (
              <span className="truncate">{s.title}</span>
            )}
            {s.date && <span className="shrink-0">· {fmtDay(s.date)}</span>}
          </li>
        ))}
      </ul>
    </footer>
  );
}

function PromoCard({ p }: { p: HuntPromo }) {
  const dead = p.status === "vencida";
  const conf = { alta: "deal", media: "caution", baja: "outline" } as const;
  const window =
    p.validFrom && p.validUntil
      ? `Del ${fmtDay(p.validFrom)} al ${fmtDay(p.validUntil)}`
      : p.validUntil
        ? `${dead ? "Venció" : "Hasta"} el ${fmtDay(p.validUntil)}`
        : p.validFrom
          ? `Desde el ${fmtDay(p.validFrom)}`
          : undefined;
  const quote = p.sources.find((s) => s.quote)?.quote;
  return (
    <li className={cn("flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-soft", dead && "opacity-70")}>
      <div className="min-w-0">
        <p className={cn("text-lg font-semibold", dead && "line-through")}>{p.benefit}</p>
        <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-sm">
          <CreditCard aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="font-medium">{p.bank}</span>
          {p.card && <span className="text-muted-foreground">· {p.card}</span>}
          {p.store && <span className="text-muted-foreground">· en {p.store}</span>}
        </p>
      </div>
      {p.conditions && <p className="text-xs text-muted-foreground">{p.conditions}</p>}
      {p.bins.length > 0 && (
        <p className="text-xs">
          <span className="text-muted-foreground">Tarjetas que empiezan con: </span>
          <span className="font-mono font-medium tracking-wide">{p.bins.map((b) => `${b.slice(0, 4)} ${b.slice(4)}`).join(" · ")}</span>
        </p>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        {p.status === "proxima" && <Badge variant="brand">Próximamente</Badge>}
        {p.status === "dudosa" && <Badge variant="outline">Por confirmar</Badge>}
        {!dead && p.status !== "proxima" && (
          <Badge variant={conf[p.confidence]}>
            <ShieldCheck aria-hidden />
            Confianza {p.confidence}
          </Badge>
        )}
        {window && (
          <Badge variant={dead ? "danger" : "outline"} className="tabular">
            <CalendarRange aria-hidden />
            {window}
          </Badge>
        )}
      </div>
      {p.reasons.length > 0 && <p className="text-xs text-muted-foreground">{p.reasons.join(" · ")}</p>}
      {quote && <blockquote className="border-l-2 pl-3 text-xs text-muted-foreground italic [overflow-wrap:anywhere]">“{quote}”</blockquote>}
      <Sources sources={p.sources} />
    </li>
  );
}
