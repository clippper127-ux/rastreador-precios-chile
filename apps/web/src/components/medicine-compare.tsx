"use client";

import { bestBenefitPrice, compareMedicines, foldText, formatCLP, nextDays, offersFromPage, perUnitLabel, QUICK_MEDICINES, sizeLabel, splitBySize, VISIT_PHARMACIES, type MedicineGroup, type MedicineOffer, type MedicineRow } from "@rastreador/core";
import { Check, ExternalLink, Loader2, Search } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState, useTransition } from "react";
import type { PharmacyAnswer } from "@/app/api/remedios/route";
import { Button } from "@/components/ui/button";
import { MedicineFinds } from "@/components/medicine-finds";
import { DidYouMean, MedicineInput } from "@/components/medicine-input";
import { PharmacyBenefits, useMyBenefits } from "@/components/pharmacy-benefits";
import { PharmacyLogo } from "@/components/pharmacy-logo";
import { usePhoneFinds } from "@/lib/phone-finds";
import { timeAgo } from "@/lib/time";
import { cn } from "@/lib/utils";

const FIRST = 4;

/** Si se corta la conexión o el servidor falla, prueba una vez más antes de avisar. */
async function findMedicine(query: string): Promise<PharmacyAnswer | { error: string }> {
  for (let i = 0; i < 2; i++) {
    try {
      const res = await fetch("/api/remedios", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query }) });
      if (res.status < 500) return (await res.json()) as PharmacyAnswer | { error: string };
    } catch {
      /* sin conexión: se reintenta */
    }
  }
  return { error: "No se pudo buscar. Revisa tu conexión y prueba de nuevo." };
}

export function MedicineCompare() {
  const [text, setText] = useState("");
  const [answer, setAnswer] = useState<PharmacyAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [version, setVersion] = useState(0);
  /** Lo que la extensión leyó en las páginas que abriste. Vive solo en esta pestaña. */
  const [fromExtension, setVisited] = useState<Record<string, MedicineOffer[]>>({});
  const phone = usePhoneFinds();
  const query = answer?.query;
  const visited = useMemo(() => {
    if (!query) return fromExtension;
    const read = Object.entries(phone).map(([id, v]) => [id, offersFromPage(id, query, v.results)] as const);
    return { ...Object.fromEntries(read.filter(([, offers]) => offers.length)), ...fromExtension };
  }, [phone, fromExtension, query]);

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.source !== window || e.origin !== location.origin) return;
      const d = e.data as { source?: string; type?: string; version?: string; pharmacy?: { id?: unknown; query?: unknown; results?: unknown } } | null;
      if (d?.source !== "rastreador-ext") return;
      if (d.type === "ready") setVersion(Number.parseFloat(d.version ?? "0") || 0);
      if (d.type === "pharmacy" && d.pharmacy && query && d.pharmacy.query === query) {
        const id = String(d.pharmacy.id);
        const offers = offersFromPage(id, query, d.pharmacy.results);
        if (offers.length) setVisited((v) => ({ ...v, [id]: offers }));
      }
    };
    window.addEventListener("message", onMsg);
    window.postMessage({ source: "rastreador-app", type: "hello" }, location.origin);
    return () => window.removeEventListener("message", onMsg);
  }, [query]);

  const search = (value: string) =>
    start(async () => {
      setError(null);
      const r = await findMedicine(value);
      if ("error" in r) {
        // Sin esto quedaban a la vista los precios del remedio anterior.
        setAnswer(null);
        return setError(r.error);
      }
      setVisited({});
      setAnswer(r);
    });

  const go = (value: string) => {
    setText(value);
    search(value);
  };

  const result = useMemo(
    () => {
      if (!answer) return null;
      // Lo que acabas de abrir es más nuevo que lo guardado: lo reemplaza.
      const seen = VISIT_PHARMACIES.flatMap((p) => (visited[p.id] ? [{ store: p.name, offers: visited[p.id]! }] : []));
      return compareMedicines(answer.query, [...answer.found.filter((f) => !seen.some((s) => s.store === f.store)), ...seen]);
    },
    [answer, visited],
  );
  // Farmacias que lo tienen pero no se pueden comparar: van a la vista, una vez cada una. El resto queda plegado.
  const compared = new Set(result?.groups.flatMap((g) => g.rows.map((r) => r.store)));
  const also = result?.loose.filter((r, i, all) => !compared.has(r.store) && all.findIndex((x) => x.store === r.store) === i) ?? [];
  const loose = result?.loose.filter((r) => !also.includes(r)) ?? [];
  // Las que ya entregaron precios no hace falta abrirlas a mano.
  const toVisit = VISIT_PHARMACIES.filter((p) => visited[p.id] || !answer?.found.some((f) => f.store === p.name && f.offers.length));
  // Las versiones anteriores a la 0.4 no leen farmacias, y Dr. Simi se lee desde la 0.5.
  const ext = version >= 0.4;
  const oldForSimi = ext && version < 0.5 && toVisit.some((p) => p.id === "drsimi");
  // Lo que ya abriste a mano deja de faltar.
  const failed = answer?.failed.filter((f) => !VISIT_PHARMACIES.some((p) => p.name === f.store && visited[p.id])) ?? [];
  const canOpen = toVisit.filter((p) => failed.some((f) => !f.limited && f.store === p.name));
  // "eutirox" → ofrece ver todo lo que trae levotiroxina.
  const active = result?.active && query && !foldText(query).includes(result.active.slice(0, -1)) ? result.active : undefined;
  const dose = query?.match(/\d+(?:[.,]\d+)?\s*(?:mg|mcg|g)\b/i)?.[0];

  return (
    <div className="flex flex-col gap-6">
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          search(text);
        }}
        className="flex flex-col gap-2"
      >
        <label htmlFor="remedio" className="text-sm font-medium">
          Remedio y dosis
        </label>
        <div className="flex gap-2">
          <MedicineInput value={text} onChange={setText} onPick={go} />
          <Button type="submit" disabled={pending || !text.trim()}>
            {pending ? <Loader2 aria-hidden className="animate-spin" /> : <Search aria-hidden />}
            Comparar
          </Button>
        </div>
        {pending && (
          <p role="status" className="text-sm text-muted-foreground">
            Consultando las farmacias…
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
        {!answer && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-sm text-muted-foreground">Prueba con:</span>
            {QUICK_MEDICINES.map((name) => (
              <Button
                key={name}
                type="button"
                variant="outline"
                size="sm"
                disabled={pending}
                onClick={() => go(name)}
              >
                {name}
              </Button>
            ))}
          </div>
        )}
      </form>

      {answer && result && (
        <div className={cn("flex flex-col gap-4", pending && "opacity-60")}>
          {failed.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-caution-soft p-3 text-sm text-caution">
              <p>
                Faltan precios de {failed.map((f) => f.store).join(", ")}.{" "}
                {failed.some((f) => f.limited)
                  ? "Hubo muchas búsquedas seguidas: espera un minuto y toca Comparar otra vez."
                  : !canOpen.length
                    ? "No respondió ahora."
                    : ext && !oldForSimi
                      ? "Ábrela y se suman solos."
                      : "Ábrela para verlos."}
              </p>
              {canOpen.map((p) => (
                <Button key={p.id} asChild variant="outline" size="sm" className="text-foreground">
                  <a href={p.openUrl(answer.query)} target="_blank" rel="noopener noreferrer">
                    Abrir {p.name}
                    <ExternalLink aria-hidden />
                  </a>
                </Button>
              ))}
            </div>
          )}
          {active && (
            <Button
              variant="outline"
              className="h-auto self-start py-2 text-left whitespace-normal"
              onClick={() => go([active, dose].filter(Boolean).join(" "))}
            >
              Ver todas las marcas con {active}
            </Button>
          )}
          {!result.groups.length && !result.loose.length && (
            <div className="rounded-xl border bg-card p-4 text-sm">
              <p>No encontré “{answer.query}”. Revisa cómo se escribe, o búscalo sin la dosis.</p>
              <DidYouMean key={answer.query} query={answer.query} onPick={go} />
            </div>
          )}
          {result.groups.slice(0, 1).map((g) => (
            <Group key={g.key} g={g} />
          ))}
          {also.length > 0 && (
            <section aria-label="También lo venden" className="rounded-xl border bg-card p-4 shadow-soft">
              <h2 className="font-medium">{result.groups.length ? "También lo venden" : "Lo venden"}</h2>
              <p className="text-xs text-muted-foreground">Su nombre no dice la dosis, el formato o la cantidad: ábrelo y revisa que sea el mismo.</p>
              <ul className="mt-2 flex flex-col divide-y">
                {also.map((r) => (
                  <Row key={r.offer.url} r={r} />
                ))}
              </ul>
            </section>
          )}
          <MedicineFinds key={answer.query} query={answer.query} />
          {result.groups.slice(1, FIRST).map((g) => (
            <Group key={g.key} g={g} />
          ))}
          {result.groups.length > FIRST && (
            <details>
              <summary className="cursor-pointer text-sm font-medium">Otras dosis y formatos ({result.groups.length - FIRST})</summary>
              <div className="mt-3 flex flex-col gap-4">
                {result.groups.slice(FIRST).map((g) => (
                  <Group key={g.key} g={g} />
                ))}
              </div>
            </details>
          )}
          {loose.length > 0 && (
            <details className="rounded-xl border bg-card p-4 shadow-soft">
              <summary className="cursor-pointer text-sm font-medium">Sin comparar: su nombre no dice la dosis, el formato o la cantidad ({loose.length})</summary>
              <ul className="mt-2 flex flex-col divide-y">
                {loose.slice(0, 20).map((r) => (
                  <Row key={r.offer.url} r={r} />
                ))}
              </ul>
            </details>
          )}

          {toVisit.length > 0 && <section aria-labelledby="otras" className="flex flex-col gap-2 rounded-xl border bg-card p-4 shadow-soft">
            <h2 id="otras" className="text-sm font-medium">
              Otras farmacias
            </h2>
            <p className="text-sm text-muted-foreground">
              {ext
                ? "Ábrelas aquí y la extensión suma sus precios a la comparación. En Novasalud, busca el remedio en su página."
                : "Ábrelas para ver sus precios. En el computador, la extensión los suma sola."}
            </p>
            {!ext && (
              <Link href="/leer" className="w-fit text-sm text-brand underline-offset-4 hover:underline">
                En el celular: súmalos con un botón
              </Link>
            )}
            {oldForSimi && <p className="text-sm text-caution">Para sumar Dr. Simi, actualiza la extensión: en chrome://extensions toca el ícono de recargar.</p>}
            <div className="flex flex-wrap gap-2">
              {toVisit.map((p) => (
                <Button key={p.id} asChild variant={visited[p.id] ? "secondary" : "outline"} size="sm">
                  <a href={p.openUrl(answer.query)} target="_blank" rel="noopener noreferrer">
                    {visited[p.id] && <Check aria-hidden className="text-deal" />}
                    {p.name}
                    {visited[p.id] ? ` (${visited[p.id]!.length})` : ""}
                    <ExternalLink aria-hidden />
                  </a>
                </Button>
              ))}
            </div>
          </section>}
        </div>
      )}
      <PharmacyBenefits />
    </div>
  );
}

/** Un puesto por farmacia, con envases del mismo tamaño; los otros tamaños van aparte y el resto queda plegado. */
function Group({ g }: { g: MedicineGroup }) {
  const { size, main, others, rest, better } = splitBySize(g.rows);
  const unit = g.rows[0]!.med.unit;
  return (
    <section aria-label={g.label} className="rounded-xl border bg-card p-4 shadow-soft">
      <h2 className="font-medium">
        {g.label}
        {size && ` · ${size}`}
      </h2>
      <p className="text-xs text-muted-foreground">
        {main.length === 1 ? "Solo en 1 farmacia" : `En ${main.length} farmacias`}
        {main.length > 1 && (size ? " · del envase más barato al más caro" : ` · envases de distinto tamaño, ordenados por precio de cada ${unit}`)}
      </p>
      <ol className="mt-2 flex flex-col divide-y">
        {main.map((r, i) => (
          <Row key={r.offer.url} r={r} place={main.length > 1 ? i + 1 : undefined} showSize={!size} />
        ))}
      </ol>
      {better && (
        <p className="border-t py-2.5 text-sm">
          Cada {unit} sale más barato en el envase de {sizeLabel(better.med)}:{" "}
          <a href={better.offer.url} target="_blank" rel="noopener noreferrer" className="font-medium text-brand underline-offset-4 hover:underline">
            {formatCLP(better.price)} en {better.store}
          </a>{" "}
          ({perUnitLabel(better)}).
        </p>
      )}
      {others.length > 0 && (
        <div className="border-t pt-3">
          <h3 className="text-sm font-medium">En otro tamaño</h3>
          <ul className="flex flex-col divide-y">
            {others.map((r) => (
              <Row key={r.offer.url} r={r} showSize />
            ))}
          </ul>
        </div>
      )}
      {rest.length > 0 && (
        <details className="border-t pt-3">
          <summary className="cursor-pointer text-sm text-muted-foreground hover:text-foreground">
            {rest.length === 1 ? "Ver 1 producto más" : `Ver ${rest.length} productos más`} de estas farmacias
          </summary>
          <ul className="mt-1 flex flex-col divide-y">
            {rest.slice(0, 40).map((r) => (
              <Row key={r.offer.url} r={r} showSize />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function Row({ r, place, showSize }: { r: MedicineRow; place?: number; showSize?: boolean }) {
  const best = place === 1;
  const [mine] = useMyBenefits();
  const cheaper = bestBenefitPrice(r.store, r.offer.priceNormal ?? r.price, r.price, mine);
  return (
    <li>
      <a href={r.offer.url} target="_blank" rel="noopener noreferrer" className="flex items-center justify-between gap-3 py-2.5 text-sm hover:text-brand">
        <span className="flex shrink-0 flex-col items-center gap-1.5 sm:flex-row sm:gap-3">
          {place && (
            <span aria-hidden className={cn("tabular grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold", best ? "bg-deal-soft text-deal" : "bg-muted text-muted-foreground")}>
              {place}
            </span>
          )}
          <PharmacyLogo store={r.store} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="font-medium">{r.store}</span>
          <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">{r.offer.title}</span>
          {r.offer.priceCard != null && <span className="block text-xs text-card-price">{formatCLP(r.offer.priceCard)} con club o convenio</span>}
          {r.offer.programs?.includes("laboratorio") ? (
            <span className="block text-xs text-card-price">
              Con convenio del laboratorio: es para todos, aceptas sus condiciones al pagar. Sin él, {formatCLP(r.offer.priceNormal ?? r.price)}
            </span>
          ) : r.offer.programs?.length ? (
            <span className="block text-xs text-card-price">Descuento con {r.offer.programs.map((p) => (p === "fonasa" ? "Fonasa" : "código Mi Salcobrand")).join(" o ")}: pídelo en el local</span>
          ) : null}
          {cheaper && (
            <span className="block text-xs font-medium text-deal">
              Aprox. {formatCLP(cheaper.price)} {cheaper.today ? "hoy" : `el ${nextDays().find((d) => d.date === cheaper.date)!.name}`} con {cheaper.benefit.who}
            </span>
          )}
          {r.offer.checkedAt && <span className="block text-xs text-muted-foreground">Precio de {timeAgo(r.offer.checkedAt)}</span>}
        </span>
        <span className="shrink-0 text-right">
          <span className={cn("tabular block font-semibold", best && "text-deal")}>{formatCLP(r.price)}</span>
          {showSize && sizeLabel(r.med) && <span className="tabular block text-xs">{sizeLabel(r.med)}</span>}
          {r.perUnit && <span className="tabular block text-xs text-muted-foreground">{perUnitLabel(r)}</span>}
        </span>
      </a>
    </li>
  );
}
