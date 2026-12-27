import { dropKnownFromGoogle, EXTENSION_STORES, GOOGLE_PREFIX, isGoogleResult, isSiteStore, OPEN_SHOPS, eanFromQuery, groupResults, missingWords, mixStores, parseListingUrl, productSites, storeCounts, styleCodes, variantChoices, withoutOneWord, type ResultGroup, type SearchResult, type StoreCoupon, type StoreDay, bestDay, couponFor, dayFits, daysForSearch, sameStore } from "@rastreador/core";
import { schema } from "@rastreador/db";
import { activeCoupons } from "@rastreador/db/judge";
import { Barcode, ExternalLink, SearchX } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { ResultGroupCard } from "@/components/result-group-card";
import { Button } from "@/components/ui/button";
import { StoreDays } from "@/components/store-days";
import { StoreSearchLinks, type StoreLink } from "@/components/store-search-links";
import { CardSkeleton, LoadingLabel } from "@/components/page-skeleton";
import { db } from "@/lib/db";
import { capturedResults, knownListings, listingsByEan, mentionsFor, nameFromOpenFoodFacts, parseQuery, searchGoogle, searchServerStores, searchSoloTodo, searchWebStores, seenFor, storeDaysFor } from "@/lib/search";
import { getUser } from "@/lib/supabase/server";
import type { WebStoreFind } from "@rastreador/db/web-stores";

export const metadata: Metadata = { title: "Resultados" };
/** Pregunta a muchas tiendas a la vez; algunas tardan. */
export const maxDuration = 60;

/**
 * Tiendas que la extensión busca sola al abrir los resultados: su robots.txt permite el buscador (revisado el 2026-12-26)
 * y al servidor no le responden, o solo a veces (Sodimac). PC Factory lo prohíbe, el de Lider es ambiguo y Paris y Ripley no lo dejan leer: van con el botón.
 */
const AUTO_STORES = new Set(["belsport", "sodimac", "tottus", "mercadolibre"]);

export default async function BuscarPage({ searchParams }: { searchParams: Promise<{ q?: string; ean?: string; todo?: string }> }) {
  const { q: raw = "", ean: fromEan, todo } = await searchParams;
  const loose = todo === "1";
  const q = parseQuery(raw);
  if (!q.tokens.length) redirect("/");

  // Búsqueda por código de barras (p. ej. desde una foto): las tiendas no buscan por EAN.
  // 1) lo que ya conocemos con ese EAN; 2) nombre según Open Food Facts → buscar por nombre.
  const ean = eanFromQuery(q);
  let known: SearchResult[] = [];
  if (ean) {
    known = await listingsByEan(ean);
    if (!known.length) {
      const name = await nameFromOpenFoodFacts(ean);
      if (name) redirect(`/buscar?q=${encodeURIComponent(name)}&ean=${ean}`);
    }
  }

  // Las tiendas se consultan desde ya, sin esperar lo demás.
  const live = Promise.all([searchServerStores(q), searchSoloTodo(q)]);
  live.catch(() => {}); // Si falla, el error sale donde se usa.
  const [user, stores] = await Promise.all([getUser(), db().select().from(schema.stores)]);
  const names = Object.fromEntries([...OPEN_SHOPS, ...stores].map((s) => [s.id, s.name]));
  const google = user ? searchGoogle(user.id, q) : Promise.resolve(undefined);
  // Otras tiendas chilenas, por internet. Se saltan las que ya se consultan directo.
  const direct = [...OPEN_SHOPS.map((s) => s.id.replace(/^web:/, "")), ...stores.filter((s) => s.enabled && s.searchMode === "server").map((s) => s.domain)].map((h) => h.replace(/^www\./, "")).sort();
  const web = user ? searchWebStores(q, direct) : Promise.resolve(undefined);
  const mentions = user ? mentionsFor(user.id, q) : Promise.resolve([]);
  mentions.catch(() => {}); // seenFor lo maneja.
  const coupons = user ? activeCoupons(db(), user.id).catch(() => []) : Promise.resolve([]);
  const days = storeDaysFor(user?.id);
  const captured = user ? await capturedResults(user.id, q) : [];
  const capturedIds = new Set(captured.map((c) => c.storeId));
  const extIds = new Set(EXTENSION_STORES.map((s) => s.id));

  const links: StoreLink[] = stores
    .filter((s) => s.enabled && s.searchMode === "link" && s.searchUrlTemplate)
    .map((s) => ({
      id: s.id,
      name: s.name,
      // #rq= le dice a la extensión qué buscaste (las tiendas a veces redirigen y pierden la consulta).
      url: `${s.searchUrlTemplate!.replace("{query}", encodeURIComponent(q.raw))}#rq=${encodeURIComponent(q.raw)}`,
      viaExtension: extIds.has(s.id),
      auto: AUTO_STORES.has(s.id),
      captured: capturedIds.has(s.id),
    }))
    .sort((a, b) => Number(b.viaExtension) - Number(a.viaExtension));

  const common = { q, loose, live, mentions, coupons, days, userId: user?.id, captured: [...known, ...captured.flatMap((c) => c.results)], names };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={`“${q.raw}”`} description="Precios por producto y tienda." />
      {fromEan && /^\d{8,14}$/.test(fromEan) && (
        <p role="status" className="flex items-center gap-2 rounded-xl bg-accent p-3 text-sm text-accent-foreground">
          <Barcode aria-hidden className="size-4 shrink-0" />
          El código {fromEan} corresponde a este producto según Open Food Facts.
        </p>
      )}
      {ean && !known.length && (
        <p role="status" className="flex items-center gap-2 rounded-xl bg-caution-soft p-3 text-sm text-caution">
          <Barcode aria-hidden className="size-4 shrink-0" />
          No encontramos el código {ean}: las tiendas no buscan por código de barras. Escribe el nombre del producto o, si está activo, usa la foto sin código para que la IA lo reconozca.
        </p>
      )}

      {/* Primero lo de las tiendas; cuando llega Google Shopping, se suma. */}
      <Suspense key={`${q.raw}|${loose}`} fallback={<ResultsSkeleton />}>
        <Suspense fallback={user ? <Results {...common} waiting /> : <ResultsSkeleton />}>
          <Results {...common} google={google} web={web} />
        </Suspense>
      </Suspense>

      <section aria-labelledby="otras" className="rounded-xl border bg-card p-4 shadow-soft sm:p-5">
        <h2 id="otras" className="font-medium">Seguir buscando en la tienda</h2>
        <p className="mt-1 mb-3 text-sm text-muted-foreground">Abre la búsqueda ya hecha en cada tienda.</p>
        <StoreSearchLinks key={q.raw} links={links} query={q.raw} />
        <h3 className="mt-5 text-sm font-medium">Comparar en otros sitios</h3>
        <p className="mt-0.5 mb-2 text-sm text-muted-foreground">Abren tu búsqueda en otra pestaña; sus precios no se suman a esta página.</p>
        <div className="flex flex-wrap gap-2">
          {productSites(q.raw).map((s) => (
            <Button key={s.name} asChild variant="outline" size="sm">
              <a href={s.url} target="_blank" rel="noopener noreferrer">
                {s.name}
                <ExternalLink aria-hidden />
              </a>
            </Button>
          ))}
        </div>
      </section>
    </div>
  );
}

async function Results({
  q,
  loose: wantLoose,
  userId,
  captured,
  names: storeNames,
  live: liveSearch,
  google: googleSearch,
  web: webSearch,
  waiting = false,
  mentions,
  coupons: couponList,
  days: dayList,
}: {
  q: ReturnType<typeof parseQuery>;
  loose: boolean;
  userId?: string;
  captured: SearchResult[];
  names: Record<string, string>;
  live: Promise<[Awaited<ReturnType<typeof searchServerStores>>, Awaited<ReturnType<typeof searchSoloTodo>>]>;
  google?: ReturnType<typeof searchGoogle>;
  web?: Promise<WebStoreFind | undefined>;
  /** Adelanto mientras Google Shopping responde. */
  waiting?: boolean;
  mentions: ReturnType<typeof mentionsFor>;
  coupons: Promise<StoreCoupon[]>;
  days: Promise<StoreDay[]>;
}) {
  const [[stores, solotodo], google, web] = await Promise.all([liveSearch, googleSearch, webSearch]);
  // De las tiendas chicas no se avisa si una falla: son muchas y no cambia nada para quien busca.
  const small = new Set(["vans", ...OPEN_SHOPS.map((s) => s.id)]);
  const server = [...stores.filter((s) => !small.has(s.storeId) && !isSiteStore(s.storeId)), solotodo, ...(google ? [google] : [])];
  // Precios ya conocidos de fichas que alguien sigue (también de tiendas que no se pueden buscar),
  // por nombre o por el código de modelo de los resultados (mismo modelo en otra tienda).
  const live = [...stores.flatMap((s) => s.results), ...captured, ...solotodo.results, ...(web?.results ?? [])];
  const known = await knownListings(q, [...new Set(live.flatMap((r) => styleCodes(r)))]).catch(() => []);
  // Misma ficha desde varias fuentes: manda la tienda directa, luego la extensión, SoloTodo y al final lo ya conocido.
  const seen = new Set<string>();
  const fromGoogle = dropKnownFromGoogle(google?.results ?? [], [...live, ...known], { ...web?.names, ...storeNames });
  const names = { ...web?.names, ...storeNames, ...Object.fromEntries(fromGoogle.filter(isGoogleResult).map((r) => [r.storeId, r.storeId.slice(GOOGLE_PREFIX.length)])) };
  const all = [...live, ...known, ...fromGoogle].filter((r) => {
    const p = parseListingUrl(r.url);
    const key = p.ok ? p.url : r.url;
    return !seen.has(key) && !!seen.add(key);
  });
  const exact = groupResults(all, q, { loose: wantLoose });
  const loose = wantLoose;
  const groups = mixStores(exact);
  const inStores = storeCounts(groups);
  const shown = groups.slice(0, 40);
  const [history, coupons, days] = await Promise.all([seenFor(mentions, shown), couponList, dayList]);
  // Un descuento de toda la tienda sirve si esa tienda está en los resultados o en lo que escribiste ("zapatillas nike").
  const titles = shown.map((g) => g.title);
  const fits = daysForSearch(days, q.raw, titles, inStores.map((s) => names[s.storeId] ?? s.storeId));
  const dayPanel = !waiting && <StoreDays deals={fits} />;
  // Cuántos productos parecidos (accesorios, juegos, otras palabras) quedaron fuera de la búsqueda exacta.
  const hidden = loose ? 0 : groupResults(all, q, { loose: true }).length - groups.length;
  const base = `/buscar?q=${encodeURIComponent(q.raw)}`;
  // Sin coincidencias se explica qué palabra no aparece; lo parecido solo se muestra si lo pides.
  const missing = groups.length ? [] : missingWords(q, all);
  const choices = variantChoices(groups, q);
  const issues = server.filter((s) => s.status === "limited" || s.status === "error" || s.status === "blocked");

  // Encontradas en internet y que nadie ha agregado: la app no puede asegurar que sean confiables.
  const newStores = Object.keys(web?.names ?? {}).filter((id) => !storeNames[id]);
  // Tiendas donde está, pero sin precio legible; no se repiten las que ya salieron con precio.
  const more = (web?.links ?? []).filter((l) => !inStores.some((s) => sameStore(names[s.storeId] ?? s.storeId, l.store)));

  return (
    <section aria-label="Resultados" className="flex flex-col gap-4">
      {waiting && <LoadingLabel>Buscando en más tiendas…</LoadingLabel>}
      {issues.length > 0 && (
        <p className="rounded-xl bg-caution-soft p-3 text-sm text-caution">
          {issues.map((s) => `${s.storeName}: ${s.status === "limited" ? "muchas búsquedas seguidas, intenta en un minuto" : "no respondió"}`).join(" · ")}
        </p>
      )}
      {hidden > 0 && groups.length > 0 && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border bg-card p-3 text-sm text-muted-foreground">
          <span>
            Solo coincidencias exactas. Ocultamos {hidden} {hidden === 1 ? "resultado parecido" : "resultados parecidos"} (otros
            modelos, marcas o accesorios).
          </span>
          <Link href={`${base}&todo=1`} className="font-medium text-brand underline-offset-4 hover:underline">
            Ver también los parecidos
          </Link>
        </p>
      )}
      {loose && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border bg-card p-3 text-sm text-muted-foreground">
          <span>Mostrando también resultados parecidos.</span>
          <Link href={base} className="font-medium text-brand underline-offset-4 hover:underline">
            Solo exactos
          </Link>
        </p>
      )}
      {choices.length > 0 && (
        <nav aria-label="Elige la versión" className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium">Elige la versión:</span>
          {choices.map((c) => (
            <Link
              key={c.token}
              href={`/buscar?q=${encodeURIComponent(`${q.raw} ${c.label.replace(/\.$/, "")}`)}${loose ? "&todo=1" : ""}`}
              className="tabular inline-flex h-9 items-center gap-1.5 rounded-full border bg-card px-3 text-sm hover:border-brand hover:text-brand"
            >
              {c.label}
              <span className="text-xs text-muted-foreground">{c.count}</span>
            </Link>
          ))}
        </nav>
      )}
      {!groups.length && waiting ? null : !groups.length ? (
        <>
          <EmptyState
            icon={SearchX}
            title="No encontramos ese producto exacto"
            description={
              all.length && missing.length
                ? `Ningún resultado dice ${missing.map((w) => `“${w}”`).join(" ni ")}. Revisa cómo está escrito o abre la búsqueda en una tienda, más abajo.`
                : "Prueba con menos palabras (marca + modelo funciona mejor) o abre la búsqueda en una tienda, más abajo."
            }
          />
          {withoutOneWord(q, all).map((s) => (
            <Link
              key={s.query}
              href={`/buscar?q=${encodeURIComponent(s.query)}`}
              className="inline-flex min-h-11 items-center justify-center self-center rounded-full bg-foreground px-5 py-2 text-center text-sm font-medium text-background hover:opacity-90"
            >
              Buscar “{s.query}” ({s.count})
            </Link>
          ))}
          {hidden > 0 && (
            <Link
              href={`${base}&todo=1`}
              className="inline-flex h-11 items-center justify-center self-center rounded-full border bg-card px-5 text-sm font-medium hover:border-brand hover:text-brand"
            >
              Ver {hidden} {hidden === 1 ? "parecido" : "parecidos"}
            </Link>
          )}
        </>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            {groups.length} {groups.length === 1 ? "producto" : "productos"} en {inStores.length} {inStores.length === 1 ? "tienda" : "tiendas"}:{" "}
            {inStores.slice(0, 10).map((s) => `${names[s.storeId] ?? s.storeId} (${s.count})`).join(", ")}
            {inStores.length > 10 && ` y ${inStores.length - 10} más`}
          </p>
          {userId && !google && !waiting && (
            <p className="rounded-xl border bg-card p-3 text-sm text-muted-foreground">
              ¿Quieres comparar más tiendas (Paris, Ripley, Mercado Libre…)? Activa Google Shopping gratis en{" "}
              <Link href="/configuracion#ias" className="font-medium text-brand underline-offset-4 hover:underline">
                Ajustes
              </Link>
              .
            </p>
          )}
          {fits.length > 0 && dayPanel}
          <div className="grid gap-4 lg:grid-cols-2">
            {shown.map((g) => (
              <ResultGroupCard key={g.key} group={g} storeNames={names} query={q.raw} seen={history[g.key]} coupons={couponsOf(g, names, coupons)} days={daysOf(g, names, days)} newStores={newStores} />
            ))}
          </div>
        </>
      )}
      {more.length > 0 && (
        <section aria-labelledby="sin-precio" className="rounded-xl border bg-card p-4 shadow-soft sm:p-5">
          <h2 id="sin-precio" className="font-medium">También está en</h2>
          <p className="mt-1 text-sm text-muted-foreground">Estas tiendas no dejan leer el precio desde aquí: ábrelas para verlo.</p>
          <ul className="mt-2 divide-y">
            {more.map((l) => (
              <li key={l.url}>
                <a href={l.url} target="_blank" rel="noopener noreferrer" className="flex min-h-11 items-center gap-3 py-2 text-sm hover:text-brand">
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{l.store}</span>
                    <span className="block truncate text-xs text-muted-foreground">{l.title}</span>
                  </span>
                  <ExternalLink aria-hidden className="size-4 shrink-0" />
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
      {(!groups.length || !fits.length) && dayPanel}
    </section>
  );
}

/** El mejor descuento por día de cada tienda del producto, si le sirve. */
function daysOf(g: ResultGroup, names: Record<string, string>, days: StoreDay[]): Record<string, StoreDay> {
  return Object.fromEntries(
    g.items.flatMap((i) => {
      const d = bestDay(days.filter((x) => sameStore(names[i.storeId] ?? i.storeId, x.store) && (x.wholeStore || dayFits(x, g.title))));
      return d ? [[i.storeId, d]] : [];
    }),
  );
}

/** Un cupón por tienda del producto, si hay uno vigente que podría servirle. */
function couponsOf(g: ResultGroup, names: Record<string, string>, coupons: StoreCoupon[]): Record<string, StoreCoupon> {
  return Object.fromEntries(
    g.items.flatMap((i) => {
      const c = coupons.length ? couponFor({ title: g.title, price: i.bestNoCard, store: names[i.storeId] ?? i.storeId }, coupons) : undefined;
      return c ? [[i.storeId, c]] : [];
    }),
  );
}

function ResultsSkeleton() {
  return (
    <div role="status">
      <LoadingLabel>Buscando en las tiendas…</LoadingLabel>
      <div className="grid gap-4 lg:grid-cols-2">
        {Array.from({ length: 4 }, (_, i) => (
          <CardSkeleton key={i} />
        ))}
      </div>
    </div>
  );
}
