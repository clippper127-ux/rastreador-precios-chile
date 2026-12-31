import { formatCLP, storeHref, type BasketPick } from "@rastreador/core";
import { compareShopping, groceryName, listShopping, type StoreLookup } from "@rastreador/db/shopping";
import { searchOneStore } from "@rastreador/db/store-search";
import { ArrowLeft, ExternalLink, Scale, ShoppingBasket, Trophy, X } from "lucide-react";
import type { Metadata } from "next";
import { unstable_cache } from "next/cache";
import Link from "next/link";
import { Suspense } from "react";
import { removeShoppingItem } from "@/app/list-actions";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { CardSkeleton, LoadingLabel } from "@/components/page-skeleton";
import { ShoppingForm } from "@/components/list-forms";
import { Button } from "@/components/ui/button";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Lista de compras" };
/** Varias cosas en varias tiendas, de a una por tienda. */
export const maxDuration = 60;

/** Precio de una cosa en una tienda, guardado 3 h: volver a comparar es inmediato y no molesta a la tienda. */
const cachedLookup = unstable_cache(
  async (storeId: string, query: string) => {
    const r = await searchOneStore(db(), storeId, query, { limit: 40 });
    // Sin respuesta no se guarda: la próxima vez se intenta de nuevo.
    if (r.status !== "ok" && r.status !== "cached") throw new Error(r.status);
    return r.results.slice(0, 40);
  },
  ["lista-compras-v1"],
  { revalidate: 3 * 3_600 },
);
const lookup: StoreLookup = (storeId, query) => cachedLookup(storeId, query).catch(() => undefined);

export default async function ComprasPage({ searchParams }: { searchParams: Promise<{ comparar?: string }> }) {
  const user = await requireUser("/listas/compras");
  const { comparar } = await searchParams;
  const items = await listShopping(db(), user.id);

  return (
    <div className="flex flex-col gap-6">
      <Link href="/listas" className="inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft aria-hidden className="size-4" /> Listas
      </Link>
      <PageHeader title="Lista de compras" description="Anota lo que necesitas y te digo en qué tienda conviene comprarlo todo junto." />

      <section aria-label="Agregar" className="rounded-xl border bg-card p-4 shadow-soft sm:p-5">
        <ShoppingForm />
      </section>

      {!items.length ? (
        <EmptyState icon={ShoppingBasket} title="Tu lista está vacía" description="Agrega cosas arriba, o escríbele al bot: /compras 2 leche descremada 1 litro, arroz" />
      ) : (
        <>
          <ul className="flex flex-col divide-y rounded-xl border bg-card shadow-soft">
            {items.map((i) => (
              <li key={i.id} className="flex items-center gap-3 px-4 py-2.5">
                <span className="tabular w-8 shrink-0 text-sm font-semibold text-muted-foreground">{i.qty}×</span>
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{i.name}</span>
                <form action={removeShoppingItem.bind(null, i.id)}>
                  <Button size="icon-sm" variant="ghost" type="submit" aria-label={`Quitar ${i.name}`}>
                    <X aria-hidden className="size-4" />
                  </Button>
                </form>
              </li>
            ))}
          </ul>
          {comparar ? (
            <Suspense
              key={items.map((i) => `${i.qty}${i.name}`).join("|")}
              fallback={
                <div role="status">
                  <LoadingLabel>Comparando en las tiendas… puede tardar hasta un minuto</LoadingLabel>
                  <CardSkeleton />
                </div>
              }
            >
              <Compared items={items} />
            </Suspense>
          ) : (
            <Button asChild size="lg" className="self-start">
              <Link href="/listas/compras?comparar=1" prefetch={false}>
                <Scale aria-hidden />
                Comparar precios
              </Link>
            </Button>
          )}
        </>
      )}
      <p className="text-xs text-muted-foreground">
        Se compara en Jumbo, Santa Isabel, Acuenta y Farmacias Ahumada, que dejan consultar sus precios. Lider, Tottus y Unimarc no lo permiten. No incluye despacho ni promociones por
        llevar varias unidades, y los precios pueden cambiar según tu local.
      </p>
    </div>
  );
}

async function Compared({ items }: { items: { name: string; qty: number }[] }) {
  const { rows, summary: s, failed, pending } = await compareShopping(items, lookup, { gapMs: 300 });
  const top = s.stores[0];
  if (!top) return <EmptyState icon={ShoppingBasket} title="No encontré esos productos" description="Prueba con nombres más simples, por ejemplo: arroz, leche descremada 1 litro." />;
  const stores = s.stores.map((t) => t.store);
  return (
    <section aria-label="Comparación" className="flex flex-col gap-4">
      {failed.length > 0 && <p className="rounded-xl bg-caution-soft p-3 text-sm text-caution">No respondió: {failed.map(groceryName).join(", ")}.</p>}
      {pending.length > 0 && <p className="rounded-xl bg-caution-soft p-3 text-sm text-caution">Faltó tiempo para revisar todo. Vuelve a comparar: lo ya revisado queda guardado.</p>}
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {s.stores.map((t, i) => (
          <li key={t.store} className={cn("rounded-xl border bg-card p-4 shadow-soft", !i && "border-deal")}>
            <p className="flex items-center gap-1.5 text-sm font-medium">
              {!i && <Trophy aria-hidden className="size-4 text-deal" />}
              {groceryName(t.store)}
              {!i && <span className="font-normal text-muted-foreground">· {t.found === items.length ? "tiene todo" : "la más completa"}</span>}
            </p>
            <p className="tabular mt-1 text-2xl font-semibold tracking-tight">{formatCLP(t.total)}</p>
            <p className="text-xs text-muted-foreground">
              Tiene {t.found} de {items.length}
              {t.missing.length > 0 && `. Falta: ${t.missing.slice(0, 3).join(", ")}${t.missing.length > 3 ? "…" : ""}`}
            </p>
            {t.versusTop && t.versusTop.diff !== 0 && (
              <p className={cn("mt-2 text-xs font-medium", t.versusTop.diff < 0 ? "text-deal" : "text-muted-foreground")}>
                Por {t.versusTop.items === 1 ? "la misma cosa" : `las mismas ${t.versusTop.items} cosas`}: {formatCLP(Math.abs(t.versusTop.diff))} {t.versusTop.diff < 0 ? "menos" : "más"} que en{" "}
                {groceryName(top.store)}
              </p>
            )}
          </li>
        ))}
      </ul>
      {s.splitSaves > 0 && (
        <p className="rounded-xl bg-deal-soft p-3 text-sm font-medium text-deal">
          Si compras cada cosa donde está más barata, ahorras {formatCLP(s.splitSaves)} más que comprando todo en {groceryName(top.store)}.
        </p>
      )}
      <ul className="flex flex-col gap-3">
        {rows.map((r) => {
          const prices = Object.values(r.picks).map((p) => p.price);
          const min = Math.min(...prices);
          return (
            <li key={r.name} className="rounded-xl border bg-card p-4 shadow-soft">
              <h2 className="font-medium [overflow-wrap:anywhere]">
                {r.qty > 1 && <span className="text-muted-foreground">{r.qty}× </span>}
                {r.name}
              </h2>
              {!prices.length ? (
                <p className="mt-1 text-sm text-muted-foreground">No lo encontré en estas tiendas.</p>
              ) : (
                <ul className="mt-2 flex flex-col divide-y">
                  {stores.filter((id) => r.picks[id]).map((id) => (
                    <Pick key={id} store={groceryName(id)} pick={r.picks[id]!} best={r.picks[id]!.price === min && prices.length > 1} />
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Pick({ store, pick, best }: { store: string; pick: BasketPick; best: boolean }) {
  return (
    <li>
      <a href={storeHref(pick.url)} target="_blank" rel="noopener noreferrer" className="flex items-center justify-between gap-3 py-2 text-sm hover:text-brand">
        <span className="min-w-0">
          <span className="font-medium">{store}</span>
          <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {pick.title}
            {pick.otherSize && <span className="text-caution"> · otro tamaño ({pick.otherSize})</span>}
          </span>
        </span>
        <span className={cn("tabular flex shrink-0 items-center gap-1.5 font-semibold", best && "text-deal")}>
          {formatCLP(pick.price)}
          <ExternalLink aria-hidden className="size-3.5 text-muted-foreground" />
        </span>
      </a>
    </li>
  );
}
