"use client";

import { ThumbsDown, ThumbsUp } from "lucide-react";
import { useOptimistic, useTransition } from "react";
import { voteDeal } from "@/app/radar-actions";
import { cn } from "@/lib/utils";

/** 👍 / 👎 de una oferta enviada: lo mismo que los botones de Telegram. Volver a tocar lo quita. */
export function DealVote({ postId, vote, title }: { postId: number; vote: 1 | -1 | null; title: string }) {
  const [pending, start] = useTransition();
  const [mine, setMine] = useOptimistic(vote);
  return (
    <div role="group" aria-label={`¿Te sirvió? ${title}`} className="flex gap-1">
      {([1, -1] as const).map((v) => {
        const on = mine === v;
        const Icon = v === 1 ? ThumbsUp : ThumbsDown;
        return (
          <button
            key={v}
            type="button"
            aria-pressed={on}
            aria-label={v === 1 ? "Me sirve" : "No me interesa"}
            title={v === 1 ? "Me sirve" : "No me interesa"}
            disabled={pending}
            onClick={() =>
              start(async () => {
                setMine(on ? null : v);
                await voteDeal(postId, on ? null : v);
              })
            }
            className={cn(
              "grid size-9 place-items-center rounded-full border transition-colors focus-visible:ring-4 focus-visible:ring-ring/15 focus-visible:outline-none",
              on ? (v === 1 ? "border-deal bg-deal-soft text-deal" : "border-danger bg-danger-soft text-danger") : "text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            <Icon aria-hidden className="size-4" />
          </button>
        );
      })}
    </div>
  );
}
