"use client";

import { formatCLP } from "@rastreador/core";
import { ThumbsDown, ThumbsUp, TrendingDown, TrendingUp, Undo2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { finishTeaching, teachVote, type Learned } from "@/app/radar-actions";
import { LoadingLabel } from "@/components/page-skeleton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { TeachDeal } from "@/lib/sent-deals";

type Vote = 1 | -1 | null;

/** Votar ofertas de a una: 👍, 👎 u omitir, con botones o con las flechas ← →. Avanza sin esperar al servidor. */
export function TeachDeck({ deck: latest, empty }: { deck: TeachDeal[]; empty: React.ReactNode }) {
  // Al terminar la página se actualiza sola: la ronda en curso no debe cambiar bajo los dedos.
  const [deck, setDeck] = useState(latest);
  const [votes, setVotes] = useState<Vote[]>([]);
  const [seen, setSeen] = useState<number[]>([]);
  const [learned, setLearned] = useState<Learned[] | "error">();
  const [failed, setFailed] = useState<{ id: number; vote: Vote }[]>([]);
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const heading = useRef<HTMLHeadingElement>(null);

  const current = deck[votes.length];
  const done = deck.length > 0 && !current;

  // En fila: si se deshace un voto recién dado, el orden en la base es el mismo que el de los toques.
  const save = (id: number, vote: Vote) => {
    saving.current = saving.current.then(() =>
      teachVote(id, vote).then(
        () => setFailed((f) => f.filter((x) => x.id !== id)),
        () => setFailed((f) => [...f.filter((x) => x.id !== id), { id, vote }]),
      ),
    );
  };

  const finish = () => {
    setLearned(undefined);
    void saving.current.then(finishTeaching).then(setLearned, () => setLearned("error"));
  };

  const answer = (vote: Vote) => {
    if (!current) return;
    if (vote) save(current.id, vote);
    setSeen((s) => [...s, current.id]);
    setVotes([...votes, vote]);
    if (votes.length + 1 === deck.length) finish();
  };

  const undo = () => {
    const last = votes.length - 1;
    if (last < 0) return;
    if (votes[last]) save(deck[last]!.id, null);
    setVotes(votes.slice(0, -1));
  };

  useEffect(() => {
    if (!current) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.target instanceof HTMLElement && e.target.closest("input, textarea, select, [role=menu]")) return;
      if (e.key === "ArrowRight") answer(1);
      else if (e.key === "ArrowLeft") answer(-1);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  useEffect(() => {
    if (done) heading.current?.focus();
  }, [done]);

  if (!deck.length) return empty;

  const retry = failed.length > 0 && (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/40 bg-danger-soft p-4 text-sm">
      <span>{failed.length === 1 ? "Un voto no se guardó." : `${failed.length} votos no se guardaron.`} Revisa tu conexión.</span>
      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          failed.forEach((f) => save(f.id, f.vote));
          if (done) finish();
        }}
      >
        Reintentar
      </Button>
    </div>
  );

  if (done) {
    const up = votes.filter((v) => v === 1).length;
    const down = votes.filter((v) => v === -1).length;
    const more = latest.filter((d) => !seen.includes(d.id));
    const list = Array.isArray(learned) ? learned : [];
    const by = (s: Learned["state"]) => list.filter((l) => l.state === s);
    return (
      <div className="flex flex-col gap-4">
        <section className="flex flex-col gap-5 rounded-xl border bg-card p-5 shadow-soft sm:p-6">
          <div>
            <h2 ref={heading} tabIndex={-1} className="text-xl font-semibold tracking-tight outline-none">
              Listo: {up} te {up === 1 ? "sirve" : "sirven"}, {down} no
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">Esto sabe el bot con todos tus votos, también los de Telegram.</p>
          </div>
          {learned === undefined && (
            <div role="status">
              <LoadingLabel>Guardando y sacando cuentas…</LoadingLabel>
            </div>
          )}
          {learned === "error" && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-3 text-sm">
              No se pudo cargar el resumen.
              <Button size="sm" variant="outline" onClick={finish}>
                Reintentar
              </Button>
            </div>
          )}
          {Array.isArray(learned) && (
            <>
              <Group icon={<TrendingUp aria-hidden className="size-4 text-deal" />} title="Te avisará más" items={by("more")} />
              <Group icon={<TrendingDown aria-hidden className="size-4 text-danger" />} title="Te avisará mucho menos" items={by("less")} />
              <Group title="Aún no está claro" hint="Cambia con 2 votos de diferencia." items={by("learning")} />
              {!list.length && <p className="text-sm text-muted-foreground">Todavía no hay votos suficientes para sacar conclusiones.</p>}
              <p className="border-t pt-4 text-xs text-muted-foreground">
                Lo que sigues te llega siempre. Para no recibir nunca una categoría, márcala en{" "}
                <Link href="/radar" className="font-medium text-brand underline-offset-4 hover:underline">
                  Radar
                </Link>
                .
              </p>
            </>
          )}
        </section>
        {retry}
        <div className="flex flex-wrap gap-2">
          {more.length > 0 && Array.isArray(learned) && (
            <Button
              onClick={() => {
                setDeck(more);
                setVotes([]);
                setLearned(undefined);
              }}
            >
              Votar {more.length} más
            </Button>
          )}
          <Button asChild variant="outline">
            <Link href="/radar/enviadas">Ver ofertas enviadas</Link>
          </Button>
        </div>
      </div>
    );
  }

  const n = votes.length + 1;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        <div role="progressbar" aria-label="Avance" aria-valuemin={0} aria-valuemax={deck.length} aria-valuenow={votes.length} className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
          <div className="h-full rounded-full bg-brand transition-[width] motion-reduce:transition-none" style={{ width: `${(votes.length / deck.length) * 100}%` }} />
        </div>
        <span className="tabular text-sm text-muted-foreground">
          {n} de {deck.length}
        </span>
      </div>

      {/* Alto fijo: los botones no se mueven entre una oferta y otra. */}
      <div aria-live="polite" aria-atomic="true" className="flex min-h-48 flex-col justify-center gap-3 rounded-xl border bg-card p-5 shadow-soft sm:p-6">
        {current!.store && <p className="text-sm text-muted-foreground">{current!.store}</p>}
        <h2 className="line-clamp-3 text-xl font-semibold tracking-tight [overflow-wrap:anywhere]">{current!.title}</h2>
        <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          {current!.now != null && <span className="tabular text-lg font-medium">{formatCLP(current!.now)}</span>}
          {current!.before != null && (
            <span className="tabular text-sm text-muted-foreground">
              <span className="sr-only">Antes </span>
              <s>{formatCLP(current!.before)}</s>
            </span>
          )}
          {current!.pct != null && (
            <Badge variant="deal" className="tabular self-center">
              −{current!.pct}%
            </Badge>
          )}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <Button size="lg" variant="outline" className="h-14 px-3" aria-keyshortcuts="ArrowLeft" onClick={() => answer(-1)}>
          <ThumbsDown aria-hidden className="text-danger" />
          No me interesa
        </Button>
        <Button size="lg" variant="outline" className="h-14 px-3" aria-keyshortcuts="ArrowRight" onClick={() => answer(1)}>
          <ThumbsUp aria-hidden className="text-deal" />
          Me sirve
        </Button>
      </div>
      <div className="flex items-center justify-between gap-2">
        <Button variant="ghost" onClick={undo} disabled={!votes.length}>
          <Undo2 aria-hidden />
          Deshacer
        </Button>
        <span aria-hidden className="hidden text-xs text-muted-foreground sm:inline">
          También con las flechas ← →
        </span>
        <Button variant="ghost" onClick={() => answer(null)}>
          Omitir
        </Button>
      </div>
      {retry}
    </div>
  );
}

function Group({ icon, title, hint, items }: { icon?: React.ReactNode; title: string; hint?: string; items: Learned[] }) {
  if (!items.length) return null;
  return (
    <div>
      <h3 className="flex items-center gap-1.5 text-sm font-semibold">
        {icon}
        {title}
      </h3>
      {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
      <ul className="mt-2 flex flex-wrap gap-1.5">
        {items.map((l) => (
          <li key={l.label} className="inline-flex items-center gap-2 rounded-full border px-3 py-1 text-sm">
            {l.label}
            <span className="tabular text-xs text-muted-foreground">
              <span aria-hidden>
                👍 {l.up} · 👎 {l.down}
              </span>
              <span className="sr-only">
                ({l.up} a favor, {l.down} en contra)
              </span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
