import { formatCLP, isOdumHandle, postUrl, storeHref } from "@rastreador/core";
import { AlertTriangle, ExternalLink, MessagesSquare, PauseCircle, Radio, Tag, Trash2, Users } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { removeDealRequest, removeSource, toggleSource } from "@/app/radar-actions";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { CouponLine } from "@/components/coupon-line";
import { RadarTabs } from "@/components/radar-tabs";
import { AddChannelForm, CheckNowButton, RadarPrefsForm, RequestForm } from "@/components/radar-forms";
import { TrackLinkButton } from "@/components/track-link-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getRadar } from "@/lib/radar";
import { requireUser } from "@/lib/supabase/server";
import { timeAgo } from "@/lib/time";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Radar de ofertas" };

const FLAG_LABEL: Record<string, string> = {
  error_precio: "Posible error de precio",
  cupon: "Cupón",
  liquidacion: "Liquidación",
  envio_gratis: "Envío gratis",
  descuento: "Descuento",
  agotada: "Agotada",
  terminada: "Terminó",
};

export default async function RadarPage({ searchParams }: { searchParams: Promise<{ fuente?: string | string[] }> }) {
  const user = await requireUser("/radar");
  const { fuente } = await searchParams;
  const r = await getRadar(user.id, typeof fuente === "string" ? fuente : undefined);
  const matched = r.posts.filter((p) => p.reasons);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Radar de ofertas"
        description="Lee canales y grupos de Telegram y te avisa cuando aparece algo que te interesa."
        actions={r.sources.length ? <CheckNowButton /> : undefined}
      />
      <RadarTabs current="radar" />

      {r.radarPaused && (
        <p role="status" className="flex flex-wrap items-center gap-2 rounded-xl border border-caution/40 bg-caution-soft p-3 text-sm">
          <PauseCircle aria-hidden className="size-4 shrink-0" />
          El radar está en pausa: no se leen tus canales ni grupos y no te llegan avisos de ofertas.
          <Link href="/configuracion#pausas" className="font-medium text-brand underline-offset-4 hover:underline">
            Reanudar en Ajustes
          </Link>
        </p>
      )}

      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
        {/* Mensajes */}
        <section aria-labelledby="mensajes" className="order-2 flex flex-col gap-3 lg:order-1">
          {/* Conversaciones resumidas con IA */}
          <h2 id="conversaciones" className="text-sm font-semibold tracking-wide text-muted-foreground uppercase">
            De qué se está hablando
          </h2>
          {r.aiEnabled && !r.aiPaused && r.aiNames.length > 0 && (
            <p className="text-xs text-muted-foreground">
              {r.aiNames.length === 1 ? "IA activa" : "IAs activas, en este orden (si una falla o llega a su límite, sigue la siguiente)"}:{" "}
              {r.aiNames.join(" → ")}
            </p>
          )}
          {r.aiPaused ? (
            <p className="rounded-xl bg-muted/60 p-3 text-sm text-muted-foreground">
              La IA está en pausa: no se hacen resúmenes nuevos.{" "}
              <Link href="/configuracion#pausas" className="text-brand underline-offset-4 hover:underline">
                Reanudar en Ajustes
              </Link>
            </p>
          ) : !r.aiEnabled ? (
            <p className="rounded-xl bg-muted/60 p-3 text-sm text-muted-foreground">
              Los resúmenes de conversación usan IA con plan gratis (Gemini, Groq, Cerebras, Mistral, OpenRouter u Ollama en
              tu PC). Se activan al pegar la clave de cualquiera de ellas en{" "}
              <Link href="/configuracion#ias" className="text-brand underline-offset-4 hover:underline">
                Ajustes → IAs
              </Link>
              .
            </p>
          ) : !r.summaries.length ? (
            <p className="rounded-xl bg-muted/60 p-3 text-sm text-muted-foreground">
              Cuando un tema se calienta en un chat (6 o más mensajes sobre lo mismo en una hora), aparece aquí resumido y te llega por el bot.
            </p>
          ) : (
            <ul className="flex flex-col gap-3">
              {r.summaries.map((s) => (
                <li key={s.id} className="rounded-xl border bg-card p-4 shadow-soft">
                  <p className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span className="flex items-center gap-1.5 font-medium text-foreground">
                      <MessagesSquare aria-hidden className="size-3.5" />
                      {s.chat}
                    </span>
                    <time dateTime={s.createdAt.toISOString()}>{timeAgo(s.createdAt)}</time>
                  </p>
                  <h3 className="mt-2 font-medium">{s.title}</h3>
                  <ul className="mt-1.5 list-disc space-y-1 pl-5 text-sm">
                    {s.bullets.map((b) => (
                      <li key={b} className="[overflow-wrap:anywhere]">{b}</li>
                    ))}
                  </ul>
                  <p className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-xs text-muted-foreground">
                    <span>{s.messageCount} mensajes · resumen hecho con IA, revisa antes de decidir</span>
                    {s.url && (
                      <a href={s.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 hover:text-foreground">
                        Ver conversación <ExternalLink aria-hidden className="size-3" />
                      </a>
                    )}
                  </p>
                </li>
              ))}
            </ul>
          )}

          <h2 id="mensajes" className="mt-4 text-sm font-semibold tracking-wide text-muted-foreground uppercase">
            Últimos 7 días {matched.length > 0 && `· ${matched.length} para ti`}
          </h2>
          {r.only && (
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-muted/60 px-4 py-2 text-sm">
              <span className="min-w-0 [overflow-wrap:anywhere]">
                Solo mensajes de <span className="font-medium">{r.only.title}</span>
              </span>
              <Link href="/radar#mensajes" className="inline-flex min-h-8 items-center text-brand underline-offset-4 hover:underline">
                Ver todas las fuentes
              </Link>
            </p>
          )}
          {!r.posts.length ? (
            <EmptyState
              icon={Radio}
              title={r.sources.length ? "Sin mensajes todavía" : "Agrega tu primer canal"}
              description={
                r.sources.length
                  ? "Los canales se revisan cada hora. También puedes tocar “Revisar ahora”."
                  : "Pega el @nombre de un canal público de ofertas, o agrega el bot a un grupo."
              }
            />
          ) : (
            r.posts.map((p) => (
              <article
                key={p.id}
                className={cn("rounded-xl border bg-card p-4 shadow-soft", p.reasons && "border-deal/50 ring-1 ring-deal/20")}
              >
                <header className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span className="flex items-center gap-1.5 font-medium text-foreground">
                    <MessagesSquare aria-hidden className="size-3.5" />
                    {p.channelTitle}
                  </span>
                  <span className="flex items-center gap-2">
                    <time dateTime={p.postedAt.toISOString()}>{timeAgo(p.postedAt)}</time>
                    {p.channelHandle && (
                      <a
                        href={postUrl(p.channelHandle, p.externalId)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 hover:text-foreground"
                      >
                        {isOdumHandle(p.channelHandle) ? "Ver en Odum" : "Ver en Telegram"} <ExternalLink aria-hidden className="size-3" />
                      </a>
                    )}
                  </span>
                </header>
                {p.reasons && (
                  <ul className="mt-2 flex flex-wrap gap-1.5">
                    {p.reasons.map((x) => (
                      <li key={x}>
                        <Badge variant="deal">{x}</Badge>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="mt-2 line-clamp-6 text-sm whitespace-pre-line [overflow-wrap:anywhere]">{p.text || "(sin texto)"}</p>
                {(p.prices.length > 0 || p.flags.length > 0 || p.discountPct || p.categories.length > 0) && (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {/* "Terminó" ya lo dice todo: no se repite "Agotada". */}
                    {p.flags.filter((f) => f !== "agotada" || !p.flags.includes("terminada")).map((f) => (
                      <Badge key={f} variant={f === "error_precio" ? "caution" : f === "terminada" ? "danger" : "outline"}>
                        {f === "error_precio" && <AlertTriangle aria-hidden />}
                        {FLAG_LABEL[f] ?? f}
                      </Badge>
                    ))}
                    {p.categories.map((c) => (
                      <Badge key={c} variant="outline" className="text-muted-foreground">
                        {c}
                      </Badge>
                    ))}
                    {p.discountPct != null && <Badge variant="outline">−{p.discountPct}%</Badge>}
                    {p.prices.slice(0, 3).map((x) => (
                      <Badge key={x} variant="outline" className="tabular">
                        <Tag aria-hidden /> {formatCLP(x)}
                      </Badge>
                    ))}
                  </div>
                )}
                {p.storeLinks.length > 0 && (
                  <ul className="mt-3 flex flex-col gap-2 border-t pt-3">
                    {p.storeLinks.map((l) => (
                      <li key={l.url} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                        <a href={storeHref(l.url)} target="_blank" rel="noopener noreferrer" className="inline-flex min-w-0 items-center gap-1.5 font-medium hover:text-brand">
                          {l.storeName} <ExternalLink aria-hidden className="size-3.5 shrink-0" />
                        </a>
                        <TrackLinkButton url={l.url} />
                      </li>
                    ))}
                  </ul>
                )}
              </article>
            ))
          )}
        </section>

        {/* Fuentes y preferencias */}
        <aside className="order-1 flex flex-col gap-4 lg:order-2">
          {r.productCoupons.length > 0 && (
            <Card id="cupones-seguidos">
              <CardHeader>
                <CardTitle className="text-base">Cupones para lo que sigues</CardTitle>
                <CardDescription>De tus canales, últimos 3 días. Pueden servir: revisa las condiciones.</CardDescription>
              </CardHeader>
              <CardContent>
                <ul className="flex flex-col divide-y">
                  {r.productCoupons.slice(0, 8).map((c) => (
                    <li key={c.id} className="py-3 first:pt-0 last:pb-0">
                      <CouponLine c={c} />
                      <ul className="mt-1 text-sm">
                        {c.products.slice(0, 3).map((p) => (
                          <li key={p.id}>
                            <Link href={`/producto/${p.id}`} className="line-clamp-1 text-brand hover:underline">
                              {p.name}
                            </Link>
                          </li>
                        ))}
                        {c.products.length > 3 && <li className="text-muted-foreground">y {c.products.length - 3} más</li>}
                      </ul>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}
          <Card id="pedidos">
            <CardHeader>
              <CardTitle className="text-base">Avísame si sale…</CardTitle>
              <CardDescription>Vigilo todos tus grupos. También se lo puedes escribir al bot: “avísame si sale una freidora bajo 40.000”.</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <RequestForm />
              {r.requests.length > 0 && (
                <ul className="flex flex-col divide-y text-sm">
                  {r.requests.map((q) => (
                    <li key={q.id} className="flex items-center justify-between gap-2 py-2">
                      <span className="min-w-0 [overflow-wrap:anywhere]">{q.text}</span>
                      <form action={removeDealRequest.bind(null, q.id)}>
                        <Button type="submit" size="icon" variant="ghost" aria-label={`Quitar ${q.text}`}>
                          <Trash2 aria-hidden />
                        </Button>
                      </form>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Fuentes</CardTitle>
              <CardDescription>Canales públicos, grupos con el bot y el foro Odum. Toca un nombre para ver solo sus mensajes.</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <AddChannelForm />
              {r.sources.length > 0 && (
                <ul className="flex flex-col divide-y rounded-xl border">
                  {r.sources.map((s) => (
                    <li key={s.id} className="flex items-center gap-3 px-3 py-2.5">
                      {s.kind === "group" ? (
                        <Users aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                      ) : (
                        <Radio aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                      )}
                      <div className="min-w-0 flex-1">
                        <Link
                          href={`/radar?fuente=${encodeURIComponent(s.id)}#mensajes`}
                          title={`Ver solo los mensajes de ${s.title}`}
                          aria-current={r.only?.id === s.id || undefined}
                          className={cn("block truncate text-sm font-medium underline-offset-4 hover:underline", !s.enabled && "text-muted-foreground line-through", r.only?.id === s.id && "text-brand")}
                        >
                          {s.title}
                        </Link>
                        <p className="truncate text-xs text-muted-foreground">
                          {s.lastError ? <span className="text-danger">No se pudo leer</span> : `Revisado ${timeAgo(s.lastCheckedAt)}`}
                        </p>
                      </div>
                      <form action={toggleSource.bind(null, s.id, !s.enabled)}>
                        <Button size="sm" variant="ghost" type="submit">
                          {s.enabled ? "Pausar" : "Activar"}
                        </Button>
                      </form>
                      <form action={removeSource.bind(null, s.id)}>
                        <Button size="icon-sm" variant="ghost" type="submit" aria-label={`Quitar ${s.title}`}>
                          <Trash2 aria-hidden className="size-4" />
                        </Button>
                      </form>
                    </li>
                  ))}
                </ul>
              )}
              <details className="rounded-xl bg-muted/60 p-3 text-sm">
                <summary className="cursor-pointer font-medium">¿Y los grupos?</summary>
                <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted-foreground">
                  <li>
                    Vincula Telegram en <Link href="/configuracion" className="text-brand underline-offset-4 hover:underline">Ajustes</Link>
                    {r.telegramLinked && " (✓ listo)"}.
                  </li>
                  <li>En @BotFather: /setprivacy → elige tu bot → Disable (para que lea los mensajes).</li>
                  <li>Agrega el bot al grupo y escribe <code>/radar</code> en el grupo.</li>
                </ol>
                <p className="mt-2 text-xs text-muted-foreground">
                  Solo funciona en grupos que permiten agregar bots. Para grupos privados que no lo permiten existe la opción de una cuenta dedicada (ver README).
                </p>
              </details>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Qué avisarte</CardTitle>
            </CardHeader>
            <CardContent>
              <RadarPrefsForm keywords={r.keywords} priceErrors={r.priceErrors} hotLevel={r.hotLevel}
                hotWords={r.hotWords}
                catsInclude={r.catsInclude}
                catsExclude={r.catsExclude}
                blockWords={r.blockWords}
              />
            </CardContent>
          </Card>
        </aside>
      </div>
    </div>
  );
}
