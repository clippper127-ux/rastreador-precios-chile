"use client";

import { BANK_NAMES, binMatches, binSearch, CARD_TIERS, CARD_TYPES, cardNetwork, type CardTier, type CardType } from "@rastreador/core";
import { ChevronDown, ExternalLink, Loader2, ShieldCheck, ThumbsDown, ThumbsUp } from "lucide-react";
import { useId, useState, useTransition } from "react";
import { setBinField, voteBin } from "@/app/coupon-actions";
import { CopyCodeButton } from "@/components/copy-code-button";
import { Badge } from "@/components/ui/badge";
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

const net = (b: BinCard) => b.yes + b.groupYes - b.no - b.groupNo;

/** Dudoso: más gente dice que no funciona. */
const failing = (b: BinCard) => b.no + b.groupNo > b.yes + b.groupYes;

/** BIN agrupados por banco: buscar por banco, categoría o dígitos (se compara en tu navegador) y decir si funciona. */
export function BinList({ items }: { items: BinCard[] }) {
  const id = useId();
  const [typed, setTyped] = useState("");
  const [filter, setFilter] = useState("");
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
                <Rows list={list} />
              </details>
            );
          })}
        </div>
      )}
      {bad.length > 0 && (
        <details className="overflow-hidden rounded-xl border bg-muted/40" open={!good.length}>
          <summary className="flex min-h-12 cursor-pointer items-center px-4 text-sm font-medium">Marcados como que no funcionan ({bad.length})</summary>
          <Rows list={bad} withBank />
        </details>
      )}
    </div>
  );
}

function Rows({ list, withBank }: { list: BinCard[]; withBank?: boolean }) {
  return (
    <ul className="divide-y border-t">
      {list.map((b) => (
        <BinRow key={b.id} b={b} withBank={withBank} />
      ))}
    </ul>
  );
}

/** Una línea por número: dígitos, qué tarjeta es y copiar. Lo demás (votar, corregir, origen) se abre al tocarla. */
function BinRow({ b, withBank }: { b: BinCard; withBank?: boolean }) {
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
            <Category id={b.id} field="bank" value={b.bank} options={BANKS} label="Banco" empty="Banco: no sé" start={start} />
            <Category id={b.id} field="type" value={b.type} options={CARD_TYPES} label="Tipo de tarjeta" empty="Tipo: no sé" start={start} />
            <Category id={b.id} field="tier" value={b.tier} options={CARD_TIERS} label="Categoría de la tarjeta" empty="Categoría: no sé" start={start} />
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
  id,
  field,
  value,
  options,
  label,
  empty,
  start,
}: {
  id: number;
  field: "bank" | "type" | "tier";
  value: string | null;
  options: Record<string, string>;
  label: string;
  empty: string;
  start: (f: () => Promise<void>) => void;
}) {
  return (
    <select
      aria-label={label}
      value={value ?? ""}
      onChange={(e) => {
        const next = e.target.value;
        start(() => setBinField(id, field, next));
      }}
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
