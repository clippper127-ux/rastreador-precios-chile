"use client";

import { BANK_NAMES, binMatches, binSearch, CARD_TIERS, CARD_TYPES, cardNetwork, type CardTier, type CardType } from "@rastreador/core";
import { ChevronDown, ExternalLink, Loader2, ShieldCheck, ThumbsDown, ThumbsUp, Undo2, X } from "lucide-react";
import { useId, useState, useTransition } from "react";
import { setBinField, voteBin } from "@/app/coupon-actions";
import { CopyCodeButton } from "@/components/copy-code-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export interface BinCard {
  id: number;
  bin: string;
  bank: string | null;
  stores: string[];
  benefit: string | null;
  type: CardType | null;
  tier: CardTier | null;
  yes: number;
  no: number;
  groupYes: number;
  groupNo: number;
  mine: boolean | null;
  seen: string;
  channel: string;
  url: string | null;
}

const BANKS = Object.fromEntries(BANK_NAMES.map((n) => [n, n]));
const NO_BANK = "Banco sin identificar";

type Field = "bank" | "type" | "tier";
type Edit = (b: BinCard, field: Field, to: string) => Promise<void>;
const VALUES: Record<Field, Record<string, string>> = { bank: BANKS, type: CARD_TYPES, tier: CARD_TIERS };
const valueName = (field: Field, v: string) => VALUES[field][v] ?? "“no sé”";

const net = (b: BinCard) => b.yes + b.groupYes - b.no - b.groupNo;

/** Dudoso: más gente dice que no funciona. */
const failing = (b: BinCard) => b.no + b.groupNo > b.yes + b.groupYes;

/** BIN agrupados por banco: buscar por banco, categoría o dígitos (se compara en tu navegador) y decir si funciona. */
export function BinList({ items }: { items: BinCard[] }) {
  const id = useId();
  const [typed, setTyped] = useState("");
  const [filter, setFilter] = useState("");
  // Vive aquí y no en la fila: al cambiar el banco, la fila se va a otro grupo.
  const [last, setLast] = useState<{ b: BinCard; field: Field; from: string; to: string; state: "saved" | "undone" | "error" }>();
  const [undoing, startUndo] = useTransition();
  const save = async (b: BinCard, field: Field, from: string, to: string, done: "saved" | "undone") => {
    try {
      await setBinField(b.id, field, to);
      setLast({ b, field, from, to, state: done });
    } catch {
      setLast({ b, field, from, to, state: "error" });
    }
  };
  const edit: Edit = (b, field, to) => save(b, field, b[field] ?? "", to, "saved");
  // Si escribe números es su tarjeta: nunca se guardan más de 6 dígitos, ni en la casilla.
  const numeric = /^[\d ]+$/.test(typed);
  const query = typed.trim();
  const searching = numeric ? query.replace(/\D/g, "").length >= 4 : query.length >= 2;
  const shown = items.filter((b) => (!searching || (numeric ? binMatches(b.bin, typed) : binSearch(b, query))) && (!filter || b.type === filter || b.tier === filter));
  const good = shown.filter((b) => !failing(b)).sort((a, b) => net(b) - net(a));
  const bad = shown.filter(failing);
  // Los bancos con más BIN primero; los sin identificar al final.
  const size = (bank: string) => good.filter((b) => (b.bank ?? "") === bank).length;
  const banks = [...new Set(good.map((b) => b.bank ?? ""))].sort((a, b) => Number(!a) - Number(!b) || size(b) - size(a) || a.localeCompare(b));
  const expanded = searching || !!filter || good.length <= 6;
  const chips = [...Object.entries(CARD_TYPES), ...Object.entries(CARD_TIERS)]
    .map(([key, label]) => ({ key, label, count: items.filter((b) => b.type === key || b.tier === key).length }))
    .filter((c) => c.count);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-in`} className="text-sm font-medium">
          Busca un banco o escribe los 6 primeros dígitos de tu tarjeta
        </label>
        <Input
          id={`${id}-in`}
          type="search"
          autoComplete="off"
          maxLength={40}
          placeholder="Ej: BCI, CMR Elite o 4567 89"
          aria-describedby={`${id}-help`}
          value={typed}
          onChange={(e) => {
            const v = e.target.value;
            setTyped(/^[\d\s-]+$/.test(v) ? v.replace(/\D/g, "").slice(0, 6).replace(/^(\d{4})(\d)/, "$1 $2") : v);
          }}
          className="sm:max-w-md"
        />
        <p id={`${id}-help`} className="flex items-start gap-1 text-xs text-muted-foreground">
          <ShieldCheck aria-hidden className="mt-px size-3.5 shrink-0" />
          Se busca solo en tu navegador: no se envía ni se guarda. Nunca escribas el número completo.
        </p>
      </div>

      {chips.length > 0 && (
        <div role="group" aria-label="Filtrar por categoría" className="flex flex-wrap gap-1.5">
          {[{ key: "", label: "Todas", count: items.length }, ...chips].map((c) => (
            <button
              key={c.key}
              type="button"
              aria-pressed={filter === c.key}
              onClick={() => setFilter(c.key)}
              className={cn(
                "h-8 rounded-full border px-3 text-xs font-medium transition-colors",
                filter === c.key ? "border-brand bg-brand/10 text-brand" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {c.label} ({c.count})
            </button>
          ))}
        </div>
      )}

      <p role="status" className={cn("text-sm", !searching && "sr-only", shown.length ? "font-medium" : "text-muted-foreground")}>
        {searching && (shown.length ? `${shown.length} ${shown.length === 1 ? "resultado" : "resultados"}` : numeric ? "Esos dígitos no están en la lista." : "Sin resultados. Prueba con otro banco o categoría.")}
      </p>

      {banks.length > 0 && (
        <div className="overflow-hidden rounded-xl border bg-card shadow-soft">
          {banks.map((bank) => {
            const list = good.filter((b) => (b.bank ?? "") === bank);
            return (
              // `key` con el estado: al buscar o filtrar se abren solos, y vuelven a cerrarse al borrar.
              <details key={`${bank}|${expanded}`} open={expanded} className="group/bank border-b last:border-b-0">
                <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 px-4 text-sm hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset [&::-webkit-details-marker]:hidden">
                  <h3 className="font-medium">
                    {bank || NO_BANK} <span className="font-normal text-muted-foreground">({list.length})</span>
                  </h3>
                  <ChevronDown aria-hidden className="ml-auto size-4 shrink-0 text-muted-foreground transition-transform group-open/bank:rotate-180 motion-reduce:transition-none" />
                </summary>
                <Rows list={list} edit={edit} />
              </details>
            );
          })}
        </div>
      )}
      {bad.length > 0 && (
        <details className="overflow-hidden rounded-xl border bg-muted/40" open={!good.length}>
          <summary className="flex min-h-12 cursor-pointer items-center px-4 text-sm font-medium">Marcados como que no funcionan ({bad.length})</summary>
          <Rows list={bad} edit={edit} withBank />
        </details>
      )}
      {/* Se guarda al elegir: queda a la vista hasta cerrarlo, por si fue un toque sin querer. */}
      <div role="status" className="pointer-events-none fixed inset-x-4 bottom-24 z-40 flex justify-center md:bottom-6">
        {last && (
          <div className="pointer-events-auto flex w-full max-w-md items-center gap-2 rounded-xl border bg-card py-2 pr-2 pl-4 shadow-lg">
            <p className="min-w-0 flex-1 text-sm">
              <span className="font-mono font-semibold">
                {last.b.bin.slice(0, 4)} {last.b.bin.slice(4)}
              </span>
              {": "}
              {last.state === "saved"
                ? `cambiaste ${valueName(last.field, last.from)} por ${valueName(last.field, last.to)}`
                : last.state === "undone"
                  ? `volvió a ${valueName(last.field, last.to)}`
                  : "no se pudo guardar. Intenta de nuevo."}
            </p>
            {last.state === "saved" && (
              <Button size="sm" variant="outline" className="h-10" disabled={undoing} onClick={() => startUndo(() => save(last.b, last.field, last.to, last.from, "undone"))}>
                {undoing ? <Loader2 aria-hidden className="animate-spin" /> : <Undo2 aria-hidden />}
                Deshacer
              </Button>
            )}
            <Button size="icon" variant="ghost" aria-label="Cerrar aviso" onClick={() => setLast(undefined)}>
              <X aria-hidden />
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

function Rows({ list, edit, withBank }: { list: BinCard[]; edit: Edit; withBank?: boolean }) {
  return (
    <ul className="divide-y border-t">
      {list.map((b) => (
        <BinRow key={b.id} b={b} edit={edit} withBank={withBank} />
      ))}
    </ul>
  );
}

/** Una línea por número: dígitos, qué tarjeta es y copiar. Lo demás (votar, corregir, origen) se abre al tocarla. */
function BinRow({ b, edit, withBank }: { b: BinCard; edit: Edit; withBank?: boolean }) {
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const panel = useId();
  const code = `${b.bin.slice(0, 4)} ${b.bin.slice(4)}`;
  const kind = [withBank && (b.bank ?? NO_BANK), cardNetwork(b.bin)].filter(Boolean).join(" · ");
  const votes = [b.yes + b.groupYes && `funcionó a ${b.yes + b.groupYes}`, b.no + b.groupNo && `no a ${b.no + b.groupNo}`].filter(Boolean).join(", ");
  return (
    <li className="bg-background/60">
      <div className="flex items-center gap-1 pr-2">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panel}
          onClick={() => setOpen(!open)}
          className="flex min-h-12 min-w-0 flex-1 items-center gap-3 py-1.5 pl-4 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
        >
          <span className="shrink-0 font-mono font-semibold tracking-wider">{code}</span>
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
            {b.type && <Badge>{CARD_TYPES[b.type]}</Badge>}
            {b.tier && <Badge variant="outline">{CARD_TIERS[b.tier]}</Badge>}
            <span>{kind}</span>
            <span>{b.seen}</span>
            {votes && <span className={failing(b) ? "text-danger" : "text-deal"}>{votes}</span>}
          </span>
          <ChevronDown aria-hidden className={cn("size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", open && "rotate-180")} />
        </button>
        <CopyCodeButton code={b.bin} compact />
      </div>
      <div id={panel} hidden={!open} className="px-4 pb-4">
        <div className="flex flex-col gap-3">
          {b.benefit && <p className="text-sm [overflow-wrap:anywhere]">{b.benefit}</p>}
          {b.stores.length > 0 && <p className="text-xs text-muted-foreground">Lo compartieron para: {b.stores.join(", ")}</p>}
          <div className="flex flex-wrap items-center gap-2">
            {([true, false] as const).map((works) => {
              const on = b.mine === works;
              const Icon = works ? ThumbsUp : ThumbsDown;
              return (
                <button
                  key={String(works)}
                  type="button"
                  aria-pressed={on}
                  disabled={pending}
                  onClick={() => start(() => voteBin(b.id, on ? null : works))}
                  className={cn(
                    "flex h-9 items-center gap-1.5 rounded-full border px-3 text-sm font-medium transition-colors disabled:opacity-60",
                    on ? (works ? "border-deal bg-deal-soft text-deal" : "border-danger bg-danger-soft text-danger") : "hover:bg-muted",
                  )}
                >
                  <Icon aria-hidden className="size-4" />
                  {works ? "Funciona" : "No funciona"}
                </button>
              );
            })}
            {pending && <Loader2 aria-label="Guardando" className="size-4 animate-spin text-muted-foreground" />}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Category value={b.bank} options={BANKS} onPick={(v) => start(() => edit(b, "bank", v))} label="Banco" empty="Banco: no sé" />
            <Category value={b.type} options={CARD_TYPES} onPick={(v) => start(() => edit(b, "type", v))} label="Tipo de tarjeta" empty="Tipo: no sé" />
            <Category value={b.tier} options={CARD_TIERS} onPick={(v) => start(() => edit(b, "tier", v))} label="Categoría de la tarjeta" empty="Categoría: no sé" />
          </div>
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span className="min-w-0 truncate">
              {b.seen} · {b.channel}
            </span>
            {b.url && (
              <a href={b.url} target="_blank" rel="noopener noreferrer" className="inline-flex shrink-0 items-center gap-1 hover:text-foreground">
                Ver mensaje <ExternalLink aria-hidden className="size-3" />
              </a>
            )}
          </p>
        </div>
      </div>
    </li>
  );
}

function Category({
  value,
  options,
  label,
  empty,
  onPick,
}: {
  value: string | null;
  options: Record<string, string>;
  label: string;
  empty: string;
  onPick: (value: string) => void;
}) {
  return (
    <select
      aria-label={label}
      value={value ?? ""}
      onChange={(e) => onPick(e.target.value)}
      className={cn("h-9 max-w-full rounded-full border bg-background px-3 text-base sm:text-sm", !value && "text-muted-foreground")}
    >
      <option value="">{empty}</option>
      {Object.entries(options).map(([k, v]) => (
        <option key={k} value={k}>
          {v}
        </option>
      ))}
    </select>
  );
}
