"use client";

import type { Seen } from "@rastreador/db/seen";
import { cleanBenefit, seenVerdict, isGoogleResult, formatCLP, formatUnitPrice, measureLabel, parseListingUrl, storeHref, unitPriceFromTitle, type ResultGroup, type StoreCoupon, type StoreDay, dayText, verdictText } from "@rastreador/core";
import { CalendarDays, CreditCard, ExternalLink, History, Link2, Loader2, Plus, Store, Ticket, TrendingDown, X } from "lucide-react";
import { useState, useTransition } from "react";
import { findGoogleStores, followGroup } from "@/app/actions";
import { SixDigitsTag } from "@/components/six-digits-tag";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { timeAgo } from "@/lib/time";
import { cn } from "@/lib/utils";

interface ExtraRow {
  url: string;
  storeId: string;
  storeName: string;
  viaExtension: boolean;
  price?: number;
  unknownStore?: boolean;
}

/**
 * Qué se sigue al tocar "Seguir producto": todas las tiendas que lo venden ellas mismas. Si solo hay vendedores
 * externos (o está agotado en todas), las tres publicaciones más baratas, para que el botón siempre sirva.
 */
export function autoPick(group: ResultGroup): string[] {
  const real = group.items.filter((i) => !isGoogleResult(i));
  const cheap = (list: typeof real) => [...list].sort((a, b) => (a.bestNoCard ?? Infinity) - (b.bestNoCard ?? Infinity)).slice(0, 3);
  const inStock = real.filter((i) => i.stockStatus !== "out_of_stock");
  const own = inStock.filter((i) => i.sellerType !== "third_party");
  return (own.length ? own.slice(0, 10) : cheap(inStock.length ? inStock : real)).map((i) => i.url);
}

export function ResultGroupCard({ group, storeNames, query, seen, coupons, days }: { group: ResultGroup; storeNames: Record<string, string>; query: string; seen?: Seen; coupons?: Record<string, StoreCoupon>; days?: Record<string, StoreDay> }) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set(autoPick(group)));
  /** Por defecto se sigue el producto entero; elegir tiendas es opcional. */
  const [choosing, setChoosing] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  // Links agregados a mano (otra tienda donde viste el mismo producto).
  const [extra, setExtra] = useState<ExtraRow[]>([]);
  const [finding, startFinding] = useTransition();
  const [findError, setFindError] = useState<string | null>(null);
  const [found, setFound] = useState(false);
  const [adding, setAdding] = useState(false);
  const [link, setLink] = useState("");
  const [linkError, setLinkError] = useState<string | null>(null);

  const addLink = () => {
    const p = parseListingUrl(link.trim());
    if (!p.ok) {
      setLinkError(
        p.reason === "unsupported"
          ? /meli\.la|mercadolibre\.com\/sec/i.test(link)
            ? "Es un link corto: ábrelo y copia la dirección completa de la ficha (o pégalo en Mis seguimientos)."
            : "Todavía no seguimos esa tienda."
          : p.reason === "not_product"
            ? `Ese link de ${p.storeName ?? "la tienda"} no es la ficha de un producto: abre el producto y copia su link.`
            : "Eso no parece un link válido.",
      );
      return;
    }
    if ([...group.items, ...extra].some((i) => i.url === p.url)) {
      setLinkError("Ese link ya está en la lista.");
      return;
    }
    setExtra((e) => [...e, { url: p.url, storeId: p.storeId, storeName: p.storeName, viaExtension: p.mode === "extension" }]);
    setSelected((s) => new Set(s).add(p.url));
    setLink("");
    setLinkError(null);
    setAdding(false);
  };
  /** Google muestra su propia ficha: aquí se piden los links reales de las tiendas, que sí se pueden seguir. */
  const loadStores = async (productUrl: string): Promise<{ rows: ExtraRow[]; picked: string[] } | undefined> => {
    setFindError(null);
    const r = await findGoogleStores(query, productUrl);
    if (!r.stores) {
      setFindError(r.error ?? "No encontramos los links.");
      return undefined;
    }
    const known = new Set([...group.items, ...extra].map((i) => i.url));
    const rows = r.stores
      .map((s) => ({ s, p: parseListingUrl(s.url) }))
      .filter(({ s, p }) => !known.has(p.ok ? p.url : s.url))
      .map(({ s, p }): ExtraRow =>
        p.ok
          ? { url: p.url, storeId: p.storeId, storeName: p.storeName, viaExtension: p.mode === "extension", price: s.price }
          : { url: s.url, storeId: "", storeName: s.store, viaExtension: false, price: s.price, unknownStore: true },
      );
    const pick = rows.filter((x) => !x.unknownStore);
    const picked = (pick.length ? pick : rows.slice(0, 1)).map((x) => x.url);
    setFound(true);
    setExtra((e) => [...e, ...rows]);
    setSelected((s) => new Set([...s, ...picked]));
    return { rows, picked };
  };
  const findStores = (productUrl: string) => startFinding(async () => void (await loadStores(productUrl)));
  const toggle = (url: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(url)) n.delete(url);
      else n.add(url);
      return n;
    });

  const google = group.items.find(isGoogleResult);
  const follow = () =>
    start(async () => {
      setError(null);
      let urls = selected;
      let rows = extra;
      // Solo salió en Google: primero hay que conseguir el link de las tiendas.
      if (!urls.size && google) {
        const got = await loadStores(google.url);
        if (!got) return;
        if (!got.picked.length) return setError("Google no dio el link directo de ninguna tienda para seguirlo.");
        urls = new Set(got.picked);
        rows = got.rows;
      }
      const items = [
        ...group.items.filter((i) => urls.has(i.url)),
        ...rows.filter((e) => urls.has(e.url)).map((e) => ({
          url: e.url,
          title: group.title,
          brand: group.brand,
          ...(e.price != null && { priceNormal: e.price, imageUrl: group.imageUrl, stockStatus: "in_stock", viaGoogle: true }),
        })),
      ];
      const r = await followGroup(items);
      if (r?.error) setError(r.error);
    });

  // Con el mejor precio que se puede pagar hoy (con tarjeta, si es más bajo).
  const best = Math.min(group.bestNoCard ?? Infinity, group.bestWithCard ?? Infinity);
  const verdict = seenVerdict(Number.isFinite(best) ? best : undefined, seen);
  const live = seen?.live && seen.live.price < best * 0.99 && seen.live.price >= best * 0.4 ? seen.live : undefined;
  const showCard = group.bestWithCard != null && group.bestNoCard != null && group.bestWithCard < group.bestNoCard;

  return (
    <article className="flex flex-col rounded-xl border bg-card shadow-soft">
      <div className="flex gap-4 p-4 sm:p-5">
        <div className="size-20 shrink-0 overflow-hidden rounded-lg bg-muted">
          {group.imageUrl && (
            // eslint-disable-next-line @next/next/no-img-element -- imágenes de tiendas de muchos dominios
            <img src={group.imageUrl} alt="" loading="lazy" className="size-full object-contain mix-blend-multiply dark:mix-blend-normal" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          {group.brand && <p className="text-xs tracking-wide text-muted-foreground uppercase">{group.brand}</p>}
          <h2 className="line-clamp-2 leading-snug font-medium">{group.title}</h2>
          {group.variant.length > 0 && (
            <p className="mt-1.5 flex flex-wrap gap-1" aria-label="Versión">
              {group.variant.map((v) => (
                <Badge key={v} variant="outline" className="tabular">
                  {measureLabel(v)}
                </Badge>
              ))}
            </p>
          )}
          <div className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="tabular text-xl font-semibold tracking-tight">
              {group.bestNoCard != null ? `desde ${formatCLP(group.bestNoCard)}` : "Sin stock"}
            </span>
            {showCard && (
              <span className="flex items-center gap-1 text-sm text-card-price">
                <CreditCard aria-hidden className="size-4" />
                <span className="tabular font-medium">{formatCLP(group.bestWithCard)}</span> con tarjeta
              </span>
            )}
          </div>
          {verdict && (
            <p className={cn("mt-1.5 flex items-start gap-1.5 text-sm font-medium", verdict.tone === "deal" ? "text-deal" : "text-caution")}>
              {verdict.tone === "deal" ? <TrendingDown aria-hidden className="mt-0.5 size-4 shrink-0" /> : <History aria-hidden className="mt-0.5 size-4 shrink-0" />}
              {verdict.text}
            </p>
          )}
        </div>
      </div>
      {live && (
        <a
          href={storeHref(live.url)}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center justify-between gap-3 border-t bg-deal-soft px-4 py-3 text-sm font-medium text-deal sm:px-5"
        >
          <span className="min-w-0">
            Oferta en tus canales {timeAgo(new Date(live.postedAt))}: {formatCLP(live.price)}
            {live.store && ` en ${live.store}`}
          </span>
          <ExternalLink aria-hidden className="size-4 shrink-0" />
        </a>
      )}

      <ul className="divide-y border-t">
        {group.items.map((i) => {
          const out = i.stockStatus === "out_of_stock";
          return (
            <li key={i.url} className={cn("flex items-center gap-3 px-4 py-3 sm:px-5", out && "opacity-60")}>
              {!choosing ? null : isGoogleResult(i) ? (
                <span aria-hidden className="size-4 shrink-0" />
              ) : (
                <input
                  type="checkbox"
                  aria-label={`Seguir en ${storeNames[i.storeId] ?? i.storeId}`}
                  checked={selected.has(i.url)}
                  onChange={() => toggle(i.url)}
                  className="size-4 shrink-0 accent-[var(--brand)]"
                />
              )}
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{storeNames[i.storeId] ?? i.storeId}</p>
                <div className="mt-0.5 flex flex-wrap gap-1.5">
                  {i.sellerType === "third_party" && <Badge variant="outline" className="block max-w-full truncate" title={i.seller}>{i.seller ? `Vende: ${i.seller}` : "Vendedor externo"}</Badge>}
                  {out && <Badge variant="danger">Sin stock</Badge>}
                  {isGoogleResult(i) && <span className="text-xs text-muted-foreground">vía Google Shopping</span>}
                  {i.solotodoEntityId != null && <span className="text-xs text-muted-foreground">vía SoloTodo</span>}
                  {(i.similar ?? 0) > 0 && !i.others?.length && (
                    <span className="text-xs text-muted-foreground">
                      +{i.similar} {i.similar === 1 ? "publicación parecida" : "publicaciones parecidas"}
                    </span>
                  )}
                  {i.checkedAt && (
                    <span suppressHydrationWarning className="text-xs text-muted-foreground">
                      precio de {timeAgo(new Date(i.checkedAt))}
                    </span>
                  )}
                </div>
                {i.history && i.history.verdict !== "unknown" && (
                  <p className={cn("mt-1 text-xs font-medium", i.history.verdict === "above" ? "text-caution" : "text-deal")}>{verdictText(i.history)}</p>
                )}
                {!!i.others?.length && (
                  <details className="mt-1 text-xs">
                    <summary className="inline-flex min-h-8 cursor-pointer items-center font-medium text-brand">
                      Ver {i.others.length === 1 ? "otra publicación" : `otras ${i.others.length} publicaciones`}
                    </summary>
                    <ul className="mt-1 divide-y">
                      {[...i.others].sort((a, b) => (a.price ?? Infinity) - (b.price ?? Infinity)).map((o) => (
                        <li key={o.url}>
                          <a href={storeHref(o.url)} target="_blank" rel="noopener noreferrer" className="flex min-h-9 items-center gap-2 py-1 hover:text-brand">
                            <span className="line-clamp-2 min-w-0 flex-1">{o.title}</span>
                            <span className="tabular font-semibold">{formatCLP(o.price)}</span>
                          </a>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                {days?.[i.storeId] && !out && (
                  <p className="mt-1 text-xs text-deal [overflow-wrap:anywhere]">
                    <CalendarDays aria-hidden className="mr-1 inline size-3.5 align-text-bottom" />
                    {days[i.storeId]!.upTo ? "Hasta " : ""}
                    {days[i.storeId]!.percent}% {days[i.storeId]!.who && `con ${days[i.storeId]!.who}`}
                    <span className="text-muted-foreground">
                      {" · "}
                      {dayText(days[i.storeId]!)}
                      {days[i.storeId]!.where === "local" && ", solo en tienda"}
                      {days[i.storeId]!.unconfirmed && " (por confirmar)"}
                    </span>
                    {days[i.storeId]!.sixDigits && <SixDigitsTag />}
                  </p>
                )}
                {coupons?.[i.storeId] && !out && (
                  <p className="mt-1 text-xs text-deal [overflow-wrap:anywhere]">
                    <Ticket aria-hidden className="mr-1 inline size-3.5 align-text-bottom" />
                    Puede servir: <span className="font-mono font-semibold select-all">{coupons[i.storeId]!.code}</span>
                    {cleanBenefit(coupons[i.storeId]!.benefit ?? undefined) && <span className="text-muted-foreground"> · {cleanBenefit(coupons[i.storeId]!.benefit ?? undefined)!.slice(0, 70)}</span>}
                  </p>
                )}
              </div>
              <div className="text-right">
                <p className="tabular text-sm font-semibold">{formatCLP(i.bestNoCard)}</p>
                {unitOf(i.title ?? group.title, i.bestNoCard) && (
                  <p className="tabular text-xs text-muted-foreground">{unitOf(i.title ?? group.title, i.bestNoCard)}</p>
                )}
                {i.priceOffer != null && i.priceNormal != null && (
                  // Más de 70 % de descuento: casi siempre un "antes" inflado (típico de vendedores internacionales).
                  i.priceOffer < i.priceNormal * 0.3 ? (
                    <p className="text-xs text-caution" title={`La tienda dice que antes costaba ${formatCLP(i.priceNormal)}`}>
                      descuento dudoso
                    </p>
                  ) : (
                    <p className="tabular text-xs text-muted-foreground line-through">{formatCLP(i.priceNormal)}</p>
                  )
                )}
                {i.priceCard != null && <p className="tabular text-xs text-card-price">{formatCLP(i.priceCard)} tarjeta</p>}
              </div>
              <a
                href={storeHref(i.url)}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Abrir en ${storeNames[i.storeId] ?? i.storeId}`}
                className="grid size-8 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <ExternalLink aria-hidden className="size-4" />
              </a>
            </li>
          );
        })}
        {extra.map((e) => (
          <li key={e.url} className="flex items-center gap-3 px-4 py-3 sm:px-5">
            {choosing && (
            <input
              type="checkbox"
              aria-label={`Seguir en ${e.storeName}`}
              checked={selected.has(e.url)}
              onChange={() => toggle(e.url)}
              className="size-4 shrink-0 accent-[var(--brand)]"
            />
            )}
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">{e.storeName}</p>
              <p className="text-xs text-muted-foreground">
                {e.price != null
                  ? e.unknownStore
                    ? "Tienda nueva: probaremos si publica su precio"
                    : "Link directo, encontrado con Google"
                  : `Agregado por ti · ${e.viaExtension ? "el precio llega al abrir la ficha con la extensión" : "el precio llega con la próxima revisión"}`}
              </p>
            </div>
            {e.price != null && (
              <>
                <p className="tabular text-sm font-semibold">{formatCLP(e.price)}</p>
                <a href={storeHref(e.url)} target="_blank" rel="noopener noreferrer" aria-label={`Abrir en ${e.storeName}`} className="grid size-8 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground">
                  <ExternalLink aria-hidden className="size-4" />
                </a>
              </>
            )}
            <button
              type="button"
              onClick={() => {
                setExtra((x) => x.filter((y) => y.url !== e.url));
                setSelected((s) => {
                  const n = new Set(s);
                  n.delete(e.url);
                  return n;
                });
              }}
              aria-label={`Quitar ${e.storeName}`}
              className="grid size-8 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X aria-hidden className="size-4" />
            </button>
          </li>
        ))}
      </ul>

      {google && !found && (
        <div className="border-t px-4 py-3 sm:px-5">
          <Button type="button" size="sm" variant="outline" onClick={() => findStores(google.url)} disabled={finding}>
            {finding ? <Loader2 aria-hidden className="animate-spin" /> : <Store aria-hidden />}
            {finding ? "Buscando los links…" : "Ver links directos"}
          </Button>
          <p className="mt-1.5 text-xs text-muted-foreground">Usa 1 de tus búsquedas gratis de Google.</p>
          {findError && (
            <p role="alert" className="mt-1.5 text-sm text-danger">
              {findError}
            </p>
          )}
        </div>
      )}

      {adding && (
        <div className="border-t px-4 py-3 sm:px-5">
          <div className="flex flex-col gap-2">
            <div className="flex flex-col gap-2 sm:flex-row">
              <label htmlFor={`link-${group.key}`} className="sr-only">
                Link de otra tienda
              </label>
              <Input
                id={`link-${group.key}`}
                type="url"
                inputMode="url"
                autoFocus
                value={link}
                onChange={(e) => {
                  setLink(e.target.value);
                  setLinkError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addLink();
                  }
                }}
                placeholder="Pega el link de la ficha en otra tienda"
                aria-invalid={linkError ? true : undefined}
                className="h-10 flex-1"
              />
              <div className="flex gap-2">
                <Button type="button" size="sm" onClick={addLink} disabled={!link.trim()}>
                  Agregar
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => setAdding(false)}>
                  Cancelar
                </Button>
              </div>
            </div>
            {linkError && (
              <p role="alert" className="text-sm text-danger">
                {linkError}
              </p>
            )}
          </div>
        </div>
      )}

      <div className="mt-auto flex flex-wrap items-center gap-2 border-t px-4 py-3 sm:px-5">
        <Button size="sm" onClick={follow} disabled={pending || (selected.size === 0 && (choosing || !google))}>
          {pending ? <Loader2 aria-hidden className="animate-spin" /> : <Plus aria-hidden />}
          {!choosing ? "Seguir producto" : selected.size === 1 ? "Seguir en 1 tienda" : `Seguir en ${selected.size} tiendas`}
        </Button>
        {group.items.length + extra.length > 1 && (
          <Button type="button" size="sm" variant="ghost" aria-expanded={choosing} onClick={() => (choosing ? (setSelected(new Set([...autoPick(group), ...extra.map((e) => e.url)])), setChoosing(false)) : setChoosing(true))}>
            {choosing ? "Seguir en todas" : "Elegir tiendas"}
          </Button>
        )}
        {!adding && (
          <Button type="button" size="sm" variant="ghost" onClick={() => setAdding(true)}>
            <Link2 aria-hidden />
            Agregar otra tienda
          </Button>
        )}
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
      </div>
    </article>
  );
}

function unitOf(title: string, price: number | undefined): string | undefined {
  const u = unitPriceFromTitle(title, price);
  return u && formatUnitPrice(u);
}
