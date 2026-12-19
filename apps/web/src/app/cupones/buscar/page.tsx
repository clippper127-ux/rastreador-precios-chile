import { chileToday, formatCLP, HUNT_KIND_LABEL, mergeHunt, type HuntCandidate, type HuntCoupon } from "@rastreador/core";
import { getHunt, listHunts, type HuntLogLine, type HuntPart } from "@rastreador/db/coupon-hunt";
import { CheckCircle2, CircleDashed, ExternalLink, History, Loader2, ShieldCheck, ThumbsDown, ThumbsUp, TriangleAlert, XCircle } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { CopyCodeButton } from "@/components/copy-code-button";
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
        description="El buscador profundo revisa internet (sitio de la tienda, redes sociales, foros, bancos, sitios de cupones), lo que ya leyó tu Radar y Telegram con la cuenta dedicada. Junta cada código con sus fuentes y te dice qué tan probable es que funcione hoy."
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
                  {[h.store, h.extra].filter(Boolean).join(" · ") || "Todas"} · {timeAgo(h.createdAt)}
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
  const coupons = mergeHunt(hunt.candidates as HuntCandidate[], chileToday());
  const log = (hunt.log as HuntLogLine[]) ?? [];
  const web = hunt.webStatus as HuntPart;
  const tg = hunt.telegramStatus as HuntPart;
  const running = (s: HuntPart) => s === "pending" || s === "running";
  const active = (running(web) || running(tg)) && Date.now() - hunt.createdAt.getTime() < 3 * 3_600_000;
  const good = coupons.filter((c) => c.status === "vigente");
  const doubtful = coupons.filter((c) => c.status === "dudoso");
  const dead = coupons.filter((c) => c.status === "vencido");
  const title = [hunt.store, hunt.extra].filter(Boolean).join(" · ") || "todas las tiendas";

  return (
    <section aria-labelledby="hunt-title" className="flex flex-col gap-5">
      <HuntAutoRefresh active={active} />
      <div className="flex flex-col gap-3 rounded-2xl border bg-muted/40 p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="hunt-title" className="text-lg font-semibold">
            Cupones para {title}
          </h2>
          <span className="text-xs text-muted-foreground">Búsqueda {timeAgo(hunt.createdAt)}</span>
        </div>
        <div className="flex flex-wrap gap-2" aria-live="polite">
          <PartBadge label="Internet" status={web} />
          <PartBadge label="Telegram" status={tg} />
        </div>
        {log.length > 0 && (
          <details className="text-sm">
            <summary className="cursor-pointer text-muted-foreground">Qué se revisó ({log.length})</summary>
            <ul className="mt-2 flex flex-col gap-1 text-xs text-muted-foreground">
              {log.map((l, i) => (
                <li key={i}>{l.text}</li>
              ))}
            </ul>
          </details>
        )}
        {running(tg) && (
          <p className="text-xs text-muted-foreground">
            La parte de Telegram la hace el radar (tu PC si está prendido, si no GitHub cada ~10 min). Esta página se actualiza sola.
          </p>
        )}
      </div>

      {!coupons.length ? (
        <p className="text-sm text-muted-foreground">
          {active ? "Buscando… los códigos van apareciendo aquí." : "No se encontraron códigos. Prueba con otro nombre de tienda o sin la categoría."}
        </p>
      ) : (
        <>
          {good.length > 0 && <CouponGroup title="Probablemente funcionan" coupons={good} />}
          {doubtful.length > 0 && <CouponGroup title="Por confirmar" hint="Poca evidencia: pruébalos, pero no cuentes con ellos." coupons={doubtful} />}
          {dead.length > 0 && (
            <details className="rounded-xl border bg-muted/40 p-3">
              <summary className="cursor-pointer text-sm font-medium">Vencidos o que ya no funcionan ({dead.length})</summary>
              <ul className="mt-3 grid gap-3 md:grid-cols-2">
                {dead.map((c) => (
                  <HuntCard key={`${c.code}|${c.store ?? ""}`} c={c} />
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  );
}

function PartBadge({ label, status }: { label: string; status: HuntPart }) {
  const map: Record<HuntPart, { text: string; variant: "default" | "deal" | "caution" | "danger" | "outline"; icon: typeof Loader2 }> = {
    pending: { text: "en cola", variant: "outline", icon: CircleDashed },
    running: { text: "buscando…", variant: "caution", icon: Loader2 },
    done: { text: "listo", variant: "deal", icon: CheckCircle2 },
    error: { text: "falló", variant: "danger", icon: XCircle },
    skipped: { text: "no disponible", variant: "outline", icon: TriangleAlert },
  };
  const m = map[status] ?? map.pending;
  return (
    <Badge variant={m.variant}>
      <m.icon aria-hidden className={status === "running" ? "animate-spin" : undefined} />
      {label}: {m.text}
    </Badge>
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
      {quote && <blockquote className="border-l-2 pl-3 text-xs text-muted-foreground italic">“{quote}”</blockquote>}
      <footer className="mt-auto border-t pt-3">
        <p className="mb-1.5 text-xs font-medium text-muted-foreground">Fuentes ({c.sources.length})</p>
        <ul className="flex flex-col gap-1 text-xs">
          {c.sources.map((s, i) => (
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
    </li>
  );
}
