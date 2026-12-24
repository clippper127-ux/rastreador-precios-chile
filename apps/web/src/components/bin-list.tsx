"use client";

import { BANK_NAMES, binMatches, CARD_TIERS, CARD_TYPES, cardNetwork, type CardTier, type CardType } from "@rastreador/core";
import { ExternalLink, Loader2, ShieldCheck, ThumbsDown, ThumbsUp } from "lucide-react";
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

const net = (b: BinCard) => b.yes + b.groupYes - b.no - b.groupNo;

/** Dudoso: más gente dice que no funciona. */
const failing = (b: BinCard) => b.no + b.groupNo > b.yes + b.groupYes;

/** BIN agrupados por banco: buscar el tuyo (se compara en tu navegador), filtrar por categoría y decir si funciona. */
export function BinList({ items }: { items: BinCard[] }) {
  const id = useId();
  const [typed, setTyped] = useState("");
  const [filter, setFilter] = useState("");
  const digits = typed.replace(/\D/g, "").slice(0, 6);
  const checking = digits.length >= 4;
  const shown = items.filter((b) => (!checking || binMatches(b.bin, digits)) && (!filter || b.type === filter || b.tier === filter));
  const good = shown.filter((b) => !failing(b)).sort((a, b) => net(b) - net(a));
  const bad = shown.filter(failing);
  // Los bancos con más BIN primero; los sin identificar al final.
  const size = (bank: string) => good.filter((b) => (b.bank ?? "") === bank).length;
  const banks = [...new Set(good.map((b) => b.bank ?? ""))].sort((a, b) => Number(!a) - Number(!b) || size(b) - size(a) || a.localeCompare(b));
  const chips = [...Object.entries(CARD_TYPES), ...Object.entries(CARD_TIERS)]
    .map(([key, label]) => ({ key, label, count: items.filter((b) => b.type === key || b.tier === key).length }))
    .filter((c) => c.count);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5 rounded-xl border bg-card p-4 shadow-soft">
        <label htmlFor={`${id}-in`} className="text-sm font-medium">
          ¿Tu tarjeta aplica? Escribe sus primeros 6 dígitos
        </label>
        <Input
          id={`${id}-in`}
          inputMode="numeric"
          autoComplete="off"
          maxLength={7}
          placeholder="Ej: 4567 89"
          value={typed}
          onChange={(e) => setTyped(e.target.value.replace(/[^\d ]/g, "").slice(0, 7))}
          className="max-w-48 font-mono tracking-wider"
        />
        <p className="flex items-start gap-1 text-xs text-muted-foreground">
          <ShieldCheck aria-hidden className="mt-px size-3.5 shrink-0" />
          Se compara solo en tu navegador: no se envía ni se guarda. Nunca escribas el número completo.
        </p>
        {checking && (
          <p role="status" className={cn("text-sm font-medium", shown.length ? "text-deal" : "text-muted-foreground")}>
            {shown.length ? `Tu tarjeta aparece en ${shown.length} ${shown.length === 1 ? "descuento" : "descuentos"}.` : "Tu tarjeta no aparece en los BIN publicados."}
          </p>
        )}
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

      {banks.map((bank) => {
        const list = good.filter((b) => (b.bank ?? "") === bank);
        return (
          <section key={bank} aria-label={bank || "Banco sin identificar"} className="flex flex-col gap-2">
            <h3 className="font-medium">
              {bank || "Banco sin identificar"} <span className="font-normal text-muted-foreground">({list.length})</span>
            </h3>
            <ul className="grid gap-3 md:grid-cols-2">
              {list.map((b) => (
                <BinItemCard key={b.id} b={b} />
              ))}
            </ul>
          </section>
        );
      })}
      {bad.length > 0 && (
        <details className="rounded-xl border bg-muted/40 p-3" open={!good.length}>
          <summary className="cursor-pointer text-sm font-medium">Marcados como que no funcionan ({bad.length})</summary>
          <ul className="mt-3 grid gap-3 md:grid-cols-2">
            {bad.map((b) => (
              <BinItemCard key={b.id} b={b} />
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function BinItemCard({ b }: { b: BinCard }) {
  const [pending, start] = useTransition();
  return (
    <li className="flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-soft">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-mono text-lg font-semibold tracking-wider">
            {b.bin.slice(0, 4)} {b.bin.slice(4)}
          </p>
          <p className="mt-0.5 text-sm">
            <span className="font-medium">{b.bank ?? "Banco sin identificar"}</span>
            {cardNetwork(b.bin) && <span className="text-muted-foreground"> · {cardNetwork(b.bin)}</span>}
          </p>
        </div>
        <CopyCodeButton code={b.bin} />
      </div>
      {b.benefit && <p className="text-sm [overflow-wrap:anywhere]">{b.benefit}</p>}
      {b.stores.length > 0 && <p className="text-xs text-muted-foreground">Lo compartieron para: {b.stores.join(", ")}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Category id={b.id} field="bank" value={b.bank} options={BANKS} label="Banco" empty="Banco: no sé" start={start} />
        <Category id={b.id} field="type" value={b.type} options={CARD_TYPES} label="Tipo de tarjeta" empty="Tipo: no sé" start={start} />
        <Category id={b.id} field="tier" value={b.tier} options={CARD_TIERS} label="Categoría de la tarjeta" empty="Categoría: no sé" start={start} />
        {b.yes + b.no > 0 && (
          <Badge variant={failing(b) ? "danger" : "deal"}>
            Funcionó a {b.yes} · no a {b.no}
          </Badge>
        )}
        {b.groupYes + b.groupNo > 0 && (
          <Badge variant={b.groupNo > b.groupYes ? "danger" : "deal"}>
            En el grupo: funcionó a {b.groupYes} · no a {b.groupNo}
          </Badge>
        )}
        {pending && <Loader2 aria-label="Guardando" className="size-4 animate-spin text-muted-foreground" />}
      </div>
      <div className="grid grid-cols-2 gap-2">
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
                "flex h-10 items-center justify-center gap-1.5 rounded-full border text-sm font-medium transition-colors disabled:opacity-60",
                on ? (works ? "border-deal bg-deal-soft text-deal" : "border-danger bg-danger-soft text-danger") : "hover:bg-muted",
              )}
            >
              <Icon aria-hidden className="size-4" />
              {works ? "Funciona" : "No funciona"}
            </button>
          );
        })}
      </div>
      <p className="mt-auto flex items-center justify-between gap-2 border-t pt-3 text-xs text-muted-foreground">
        <span className="min-w-0 truncate">
          {b.seen} · {b.channel}
        </span>
        {b.url && (
          <a href={b.url} target="_blank" rel="noopener noreferrer" className="inline-flex shrink-0 items-center gap-1 hover:text-foreground">
            Ver mensaje <ExternalLink aria-hidden className="size-3" />
          </a>
        )}
      </p>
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
