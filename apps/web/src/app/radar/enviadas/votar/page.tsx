import { ArrowLeft, ThumbsUp } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { TeachDeck } from "@/components/teach-deck";
import { Button } from "@/components/ui/button";
import { getTeachDeck } from "@/lib/sent-deals";
import { requireUser } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Enseñar al bot" };

export default async function VotarPage() {
  const user = await requireUser("/radar/enviadas/votar");
  const deck = await getTeachDeck(user.id);
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col">
      <Link href="/radar/enviadas" className="mb-4 inline-flex items-center gap-1.5 self-start text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft aria-hidden className="size-4" />
        Ofertas enviadas
      </Link>
      <PageHeader title="¿Esto te sirve?" description="Vota por el tipo de producto, no por el precio. Cada voto se guarda al tiro." />
      <TeachDeck
        deck={deck}
        empty={
          <EmptyState icon={ThumbsUp} title="No queda nada por votar" description="Cuando el bot te mande más ofertas, podrás votarlas aquí o en Telegram.">
            <Button asChild variant="outline">
              <Link href="/radar/enviadas">Ver ofertas enviadas</Link>
            </Button>
          </EmptyState>
        }
      />
    </div>
  );
}
