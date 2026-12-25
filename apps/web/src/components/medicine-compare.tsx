"use client";

import { compareMedicines, foldText, formatCLP, offersFromPage, perUnitLabel, VISIT_PHARMACIES, type MedicineGroup, type MedicineOffer, type MedicineRow } from "@rastreador/core";
import { Check, ExternalLink, Loader2, Search } from "lucide-react";
import { useEffect, useMemo, useState, useTransition } from "react";
import { findMedicine, type PharmacyAnswer } from "@/app/medicine-actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

const FIRST = 4;

export function MedicineCompare() {
  const [text, setText] = useState("");
  const [answer, setAnswer] = useState<PharmacyAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [ext, setExt] = useState(false);
  /** Lo que la extensión leyó en las páginas que abriste. Vive solo en esta pestaña. */
  const [visited, setVisited] = useState<Record<string, MedicineOffer[]>>({});
  const query = answer?.query;

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.source !== window || e.origin !== location.origin) return;
      const d = e.data as { source?: string; type?: string; version?: string; pharmacy?: { id?: unknown; query?: unknown; results?: unknown } } | null;
      if (d?.source !== "rastreador-ext") return;
      // Las versiones anteriores a la 0.4 no leen farmacias.
      if (d.type === "ready") setExt(Number.parseFloat(d.version ?? "0") >= 0.4);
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
      const r = await findMedicine(value).catch(() => ({ error: "No se pudo buscar. Prueba de nuevo." }));
      if ("error" in r) return setError(r.error);
      setVisited({});
      setAnswer(r);
    });

  const result = useMemo(
    () => answer && compareMedicines(answer.query, [...answer.found, ...VISIT_PHARMACIES.flatMap((p) => (visited[p.id] ? [{ store: p.name, offers: visited[p.id]! }] : []))]),
    [answer, visited],
  );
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
          <Input id="remedio" value={text} onChange={(e) => setText(e.target.value)} placeholder="Ej: losartán 50 mg" autoComplete="off" maxLength={80} />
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
      </form>

      {answer && result && (
        <div className={cn("flex flex-col gap-4", pending && "opacity-60")}>
          {answer.failed.length > 0 && <p className="rounded-xl bg-caution-soft p-3 text-sm text-caution">No respondió: {answer.failed.join(", ")}.</p>}
          {active && (
            <Button
              variant="outline"
              className="h-auto self-start py-2 text-left whitespace-normal"
              onClick={() => {
                const next = [active, dose].filter(Boolean).join(" ");
                setText(next);
                search(next);
              }}
            >
              Ver todas las marcas con {active}
            </Button>
          )}
          {!result.groups.length && !result.loose.length && (
            <p className="rounded-xl border bg-card p-4 text-sm">No encontré “{answer.query}”. Revisa cómo se escribe, o búscalo sin la dosis.</p>
          )}
          {result.groups.slice(0, FIRST).map((g) => (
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
          {result.loose.length > 0 && (
            <details className="rounded-xl border bg-card p-4 shadow-soft">
              <summary className="cursor-pointer text-sm font-medium">Sin comparar: su nombre no dice la dosis, el formato o la cantidad ({result.loose.length})</summary>
              <ul className="mt-2 flex flex-col divide-y">
                {result.loose.slice(0, 20).map((r) => (
                  <Row key={r.offer.url} r={r} />
                ))}
              </ul>
            </details>
          )}

          <section aria-labelledby="otras" className="flex flex-col gap-2 rounded-xl border bg-card p-4 shadow-soft">
            <h2 id="otras" className="text-sm font-medium">
              Otras farmacias
            </h2>
            <p className="text-sm text-muted-foreground">
              {ext
                ? "Ábrelas aquí y la extensión suma sus precios a la comparación. En Novasalud, busca el remedio en su página."
                : "Estas no permiten consultas automáticas: ábrelas y compara a mano. En el computador, con la extensión actualizada, sus precios se suman solos."}
            </p>
            <div className="flex flex-wrap gap-2">
              {VISIT_PHARMACIES.map((p) => (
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
          </section>
        </div>
      )}
    </div>
  );
}

function Group({ g }: { g: MedicineGroup }) {
  return (
    <section aria-label={g.label} className="rounded-xl border bg-card p-4 shadow-soft">
      <h2 className="font-medium">{g.label}</h2>
      <p className="text-xs text-muted-foreground">
        {g.stores === 1 ? "Solo en 1 farmacia" : `En ${g.stores} farmacias`} · ordenado por precio de cada {g.rows[0]!.med.unit}
      </p>
      <ul className="mt-2 flex flex-col divide-y">
        {g.rows.slice(0, 12).map((r, i) => (
          <Row key={r.offer.url} r={r} best={!i && g.rows.length > 1} />
        ))}
      </ul>
    </section>
  );
}

function Row({ r, best = false }: { r: MedicineRow; best?: boolean }) {
  return (
    <li>
      <a href={r.offer.url} target="_blank" rel="noopener noreferrer" className="flex items-center justify-between gap-3 py-2.5 text-sm hover:text-brand">
        <span className="min-w-0">
          <span className="font-medium">{r.store}</span>
          <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">{r.offer.title}</span>
          {r.offer.priceCard != null && <span className="block text-xs text-card-price">{formatCLP(r.offer.priceCard)} con club o convenio</span>}
        </span>
        <span className="shrink-0 text-right">
          <span className={cn("tabular block font-semibold", best && "text-deal")}>{perUnitLabel(r) ?? formatCLP(r.price)}</span>
          {r.perUnit && <span className="tabular block text-xs text-muted-foreground">{formatCLP(r.price)} la caja o envase</span>}
        </span>
      </a>
    </li>
  );
}
