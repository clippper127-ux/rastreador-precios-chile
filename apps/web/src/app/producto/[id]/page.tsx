import { CATALOG_STORES, EXTENSION_STORES, formatCLP, MIN_COVERAGE_DAYS_FOR_VERDICT, rankJoinCandidates, storeHref } from "@rastreador/core";
import { schema } from "@rastreador/db";
import { productCoupons } from "@rastreador/db/product-coupons";
import { inArray } from "drizzle-orm";
import { ArrowLeft, Check, Clock, ExternalLink, Loader2, Trash2, TriangleAlert } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { unwatch } from "@/app/actions";
import { AlertSettingsForm } from "@/components/alert-settings-form";
import { JoinProductForm, SplitListingButton, type JoinCandidate } from "@/components/join-forms";
import { db } from "@/lib/db";
import { ownedProducts } from "@/lib/track";
import { Alternatives, AlternativesSkeleton } from "@/components/alternatives";
import { AddToListForm } from "@/components/list-forms";
import { getLists } from "@/lib/lists";
import { ManualPriceForm } from "@/components/manual-price-form";
import { AddLinkForm, RenameProductForm } from "@/components/manual-product-forms";
import { PriceBlock } from "@/components/price-block";
import { VerdictPanel } from "@/components/verdict";
import { CouponLine } from "@/components/coupon-line";
import { RefreshWhileNew } from "@/components/refresh-while-new";
import { PriceHistoryChart } from "@/components/price-history-chart";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { requireUser } from "@/lib/supabase/server";
import { isStale, timeAgo } from "@/lib/time";
import { getProductDetail, type ListingView, type ProductDetail } from "@/lib/watches";

export const metadata: Metadata = { title: "Producto" };

const STOCK: Record<string, { label: string; variant: "deal" | "danger" | "caution" | "outline" }> = {
  in_stock: { label: "En stock", variant: "deal" },
  preorder: { label: "Preventa", variant: "caution" },
  out_of_stock: { label: "Sin stock", variant: "danger" },
  discontinued: { label: "Descontinuado", variant: "danger" },
  unknown: { label: "Stock sin confirmar", variant: "outline" },
};

const SOURCE: Record<string, string> = {
  api: "API",
  server: "Servidor",
  extension: "Extensión",
  manual: "Manual",
  pricto: "Pricto",
  feed: "Catálogo en línea",
  ai: "IA",
};

export default async function ProductoPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ nuevo?: string; unida?: string; separada?: string }>;
}) {
  const { id } = await params;
  const { nuevo, unida, separada } = await searchParams;
  const user = await requireUser(`/producto/${id}`);
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const p = await getProductDetail(user.id, id);
  if (!p) notFound();

  const pending = p.listings.every((l) => l.pending);
  const [lists, allCoupons] = await Promise.all([getLists(user.id), productCoupons(db(), user.id).catch(() => [])]);
  const coupons = allCoupons.filter((c) => c.products.some((x) => x.id === p.productId));
  const enoughData = (p.stats?.coverageDays ?? 0) >= MIN_COVERAGE_DAYS_FOR_VERDICT;

  // Para "¿Tienes este mismo producto en otra tarjeta?": las demás tarjetas, las parecidas primero.
  const owned = await ownedProducts(db(), user.id);
  const current = owned.find((o) => o.productId === p.productId);
  const names = new Map(
    owned.length > 1
      ? (
          await db()
            .select({ id: schema.products.id, name: schema.products.canonicalName })
            .from(schema.products)
            .where(inArray(schema.products.id, owned.map((o) => o.productId)))
        ).map((r) => [r.id, r.name.replace(/^Pendiente:\s*/, "")])
      : [],
  );
  const storeNames = new Map((await db().select({ id: schema.stores.id, name: schema.stores.name }).from(schema.stores)).map((s) => [s.id, s.name]));
  const joinCandidates: JoinCandidate[] = current
    ? rankJoinCandidates(current, owned).map(({ productId, score }) => {
        const o = owned.find((x) => x.productId === productId)!;
        const stores = [...new Set(o.links.map((l) => storeNames.get(l.storeId) ?? l.storeId))];
        return { id: productId, name: (names.get(productId) ?? "Producto").slice(0, 80), stores: stores.join(", "), similar: score >= 0.35 };
      })
    : [];

  return (
    <div className="flex flex-col gap-6">
      <Link
        href="/seguimientos"
        className="inline-flex w-fit items-center gap-1.5 rounded-full text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft aria-hidden className="size-4" />
        Mis seguimientos
      </Link>

      {nuevo && pending && (
        <div role="status" className="flex gap-3 rounded-xl bg-accent p-4 text-sm text-accent-foreground">
          <Loader2 aria-hidden className="mt-0.5 size-4 shrink-0 animate-spin" />
          <p>
            <strong className="font-semibold">Listo, lo estás siguiendo.</strong> El primer precio llega con la próxima
            revisión automática (cada pocas horas). Desde ahí guardamos cada cambio.
          </p>
        </div>
      )}

      {nuevo && !p.historyTried && <RefreshWhileNew />}

      {(unida || separada) && (
        <div role="status" className="flex gap-3 rounded-xl bg-deal-soft p-4 text-sm text-deal">
          <Check aria-hidden className="mt-0.5 size-4 shrink-0" />
          <p>
            {unida
              ? "Listo: las tarjetas quedaron unidas. Abajo, en “Por tienda”, están todas las tiendas con su historial."
              : "Listo: esa tienda quedó en esta tarjeta propia, con su historial y sus alertas."}
          </p>
        </div>
      )}

      {/* Encabezado */}
      <section className="grid gap-6 md:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex gap-4 sm:gap-6">
          <div className="size-24 shrink-0 overflow-hidden rounded-xl border bg-card sm:size-32">
            {p.imageUrl && (
              // eslint-disable-next-line @next/next/no-img-element -- imágenes de tiendas de muchos dominios
              <img src={p.imageUrl} alt="" className="size-full object-contain p-2" />
            )}
          </div>
          <div className="min-w-0">
            {p.brand && <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{p.brand}</p>}
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-balance sm:text-3xl">{p.name}</h1>
            <div className="-ml-3 mt-1">
              <RenameProductForm productId={p.productId} name={p.name} />
            </div>
            {p.best && !pending && (
              <p className="mt-2 flex items-center gap-1.5 text-sm text-muted-foreground">
                <Clock aria-hidden className="size-4" />
                Más barato en {p.best.storeName} · actualizado {timeAgo(p.best.lastCheckedAt)}
              </p>
            )}
          </div>
        </div>

        <Card>
          <CardContent className="flex flex-col gap-4">
            {pending ? (
              <p className="flex items-center gap-2 text-muted-foreground">
                <Loader2 aria-hidden className="size-4 animate-spin" />
                Obteniendo el primer precio…
              </p>
            ) : p.best ? (
              <>
                <PriceBlock size="lg" prices={toPrices(p.best)} />
                {p.insights.fake[p.best.id] && (
                  <p role="note" className="flex gap-2 rounded-xl bg-caution-soft p-3 text-sm text-caution">
                    <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
                    {p.insights.fake[p.best.id]!.message}
                  </p>
                )}
              </>
            ) : (
              <Badge variant="danger">Sin stock en las tiendas que sigues</Badge>
            )}
            <dl className="grid grid-cols-2 gap-3 border-t pt-4 text-sm">
              <div>
                <dt className="text-muted-foreground">Mínimo histórico</dt>
                <dd className="tabular font-medium">{p.allTimeMin ? formatCLP(p.allTimeMin.price) : "—"}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Precio habitual</dt>
                <dd className="tabular font-medium">{enoughData && p.stats ? formatCLP(p.stats.median) : "Faltan datos"}</dd>
              </div>
            </dl>
            {!pending && <VerdictPanel v={p.insights.verdict} />}
          </CardContent>
        </Card>
      </section>

      {/* Historial */}
      <Card>
        <CardHeader>
          <CardTitle>Historial de precio</CardTitle>
          <CardDescription>Cada línea es una tienda. Las punteadas son de otras fuentes: sirven para comparar, no activan avisos.</CardDescription>
        </CardHeader>
        <CardContent>
          <PriceHistoryChart
            listings={[
              ...p.listings.map((l) => ({
                id: l.id,
                storeName: l.storeName,
                lastCheckedAt: l.lastCheckedAt?.getTime() ?? null,
                current: { noCard: l.bestNoCard, withCard: l.bestWithCard },
              })),
              ...p.references.map((r) => ({ id: r.id, storeName: r.name, lastCheckedAt: null, reference: true })),
            ]}
            points={[...p.history, ...p.references.flatMap((r) => r.points.map((x) => ({ t: Date.parse(`${x.day}T12:00:00-03:00`), listingId: r.id, noCard: x.price, withCard: x.price })))]}
            allTimeMin={p.allTimeMin?.price}
            targetPrice={p.targetPrice}
          />
          <HistorySources p={p} loading={!!nuevo && !p.historyTried} />
        </CardContent>
      </Card>

      {coupons.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Cupones que pueden servir</CardTitle>
            <CardDescription>Publicados en tus canales en los últimos 3 días. Revisa las condiciones antes de pagar.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col divide-y">
            {coupons.slice(0, 5).map((c) => (
              <div key={c.id} className="py-3 first:pt-0 last:pb-0">
                <CouponLine c={c} />
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Por tienda */}
      <Card>
        <CardHeader>
          <CardTitle>Por tienda</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col divide-y">
          {p.listings.map((l) => (
            <StoreRow
              key={l.id}
              listing={l}
              fake={p.insights.fake[l.id]?.message}
              split={p.listings.length > 1 ? { productId: p.productId } : undefined}
            />
          ))}
          <div className="pt-4">
            <p className="mb-2 text-sm font-medium">¿Lo viste en otra tienda?</p>
            <AddLinkForm productId={p.productId} />
          </div>
          {joinCandidates.length > 0 && (
            <div className="pt-4">
              <JoinProductForm productId={p.productId} productName={p.name} candidates={joinCandidates} />
            </div>
          )}
        </CardContent>
      </Card>

      {/* Alternativas (se cargan aparte para no frenar la página) */}
      <Suspense fallback={<AlternativesSkeleton />}>
        <Alternatives name={p.name} brand={p.brand} urls={p.listings.map((l) => l.url)} bestNoCard={p.bestNoCard} />
      </Suspense>

      {/* Alerta + dejar de seguir */}
      <section className="grid gap-4 md:grid-cols-2">
        <AlertSettingsForm
          productId={p.productId}
          values={p.alertSettings}
          suggestedTarget={p.bestNoCard ? Math.round((p.bestNoCard * 0.9) / 1000) * 1000 : undefined}
          hasThirdParty={p.hasThirdParty}
        />
        <Card className="justify-between">
          <CardHeader>
            <CardTitle>Dejar de seguir</CardTitle>
            <CardDescription>Se borra de tu lista. El historial se conserva si otra persona lo sigue.</CardDescription>
          </CardHeader>
          <CardContent>
            <AddToListForm productId={p.productId} lists={lists.map((l) => ({ id: l.id, name: l.name }))} />
            <form action={unwatch.bind(null, p.productId)} className="mt-4">
              <Button type="submit" variant="outline" className="text-danger">
                <Trash2 aria-hidden />
                Dejar de seguir
              </Button>
            </form>
          </CardContent>
        </Card>
      </section>
    </div>
  );
}

/** De dónde viene el historial, y el mínimo que tuvo fuera de las tiendas que sigues. */
function HistorySources({ p, loading }: { p: ProductDetail; loading: boolean }) {
  const all = p.references.flatMap((r) => r.points.map((x) => ({ ...x, name: r.name })));
  const min = all.length ? all.reduce((a, b) => (b.price < a.price ? b : a)) : undefined;
  const first = [...p.history.map((h) => h.t), ...all.map((x) => Date.parse(x.day))].reduce((a, b) => Math.min(a, b), Infinity);
  const date = (t: number) => new Date(t).toLocaleDateString("es-CL", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  return (
    <div className="mt-4 flex flex-col gap-2 border-t pt-4 text-sm">
      {loading && (
        <p role="status" className="flex items-center gap-2 text-muted-foreground">
          <Loader2 aria-hidden className="size-4 animate-spin" />
          Buscando su historial en SoloTodo y en tus canales… aparece solo.
        </p>
      )}
      {min && (
        <p>
          En otras fuentes estuvo a <strong className="tabular font-semibold">{formatCLP(min.price)}</strong> el {date(Date.parse(min.day))} · {min.name}
        </p>
      )}
      {Number.isFinite(first) && <p className="text-muted-foreground">Hay precios desde el {date(first)}.</p>}
      {!loading && !p.references.length && p.history.length < 2 && <p className="text-muted-foreground">No encontré precios anteriores de este producto. Se irá armando desde hoy.</p>}
      <a
        href={`https://knasta.cl/results?q=${encodeURIComponent(p.name.split(/\s+/).slice(0, 8).join(" "))}`}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex w-fit items-center gap-1 text-brand hover:underline"
      >
        Buscar su historial en Knasta <ExternalLink aria-hidden className="size-3.5" />
      </a>
    </div>
  );
}

function toPrices(l: ListingView) {
  return {
    priceNormal: l.priceNormal ?? undefined,
    priceOffer: l.priceOffer ?? undefined,
    priceCard: l.priceCard ?? undefined,
    cardName: l.cardName ?? undefined,
  };
}

function StoreRow({ listing: l, fake, split }: { listing: ListingView; fake?: string; split?: { productId: string } }) {
  const stock = STOCK[l.stockStatus] ?? STOCK.unknown!;
  const stale = isStale(l.lastCheckedAt);
  const viaExtension = EXTENSION_STORES.some((s) => s.id === l.storeId) && !CATALOG_STORES.some((s) => s.id === l.storeId);
  return (
    <div className="flex flex-col gap-2 py-4 first:pt-0 last:pb-0">
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="font-medium">{l.storeName}</p>
        <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {l.pending ? (
            <span>
              {viaExtension
                ? "Abre la ficha con la extensión instalada para traer el precio"
                : "Esperando la primera revisión (hasta 6 horas)"}
            </span>
          ) : (
            <>
              <Badge variant={stock.variant}>{stock.label}</Badge>
              {l.stockStatus === "unknown" && <span>{viaExtension ? "Se confirma al abrir la ficha con la extensión ·" : "La tienda no lo informa ·"}</span>}
              {fake && (
                <Badge variant="caution" title={fake}>
                  <TriangleAlert aria-hidden /> Descuento dudoso
                </Badge>
              )}
              <span className={stale ? "text-caution" : undefined}>
                {stale ? "Último precio conocido " : "Actualizado "}
                {timeAgo(l.lastCheckedAt)}
              </span>
              {l.lastSource && <span>· {SOURCE[l.lastSource] ?? l.lastSource}</span>}
            </>
          )}
          {l.storeStatus === "blocked" && <Badge variant="caution">Tienda bloqueando revisiones</Badge>}
        </p>
      </div>
      <div className="flex items-center justify-between gap-4 sm:justify-end">
        {!l.pending && (
          <div className="flex flex-col sm:items-end">
            <PriceBlock prices={toPrices(l)} className="sm:items-end" />
            {l.unitPrice && <span className="tabular mt-0.5 text-xs text-muted-foreground">{l.unitPrice}</span>}
          </div>
        )}
        <Button asChild variant="outline" size="sm">
          <a href={storeHref(l.url)} target="_blank" rel="noopener noreferrer">
            {stale ? "Abrir para actualizar" : "Ver en tienda"}
            <ExternalLink aria-hidden />
          </a>
        </Button>
      </div>
    </div>
    {(stale || viaExtension) && <ManualPriceForm listingId={l.id} storeName={l.storeName} />}
    {split && (
      <div className="-ml-3">
        <SplitListingButton productId={split.productId} listingId={l.id} storeName={l.storeName} />
      </div>
    )}
    </div>
  );
}
