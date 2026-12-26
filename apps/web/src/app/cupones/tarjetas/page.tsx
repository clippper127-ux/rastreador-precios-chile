import { CreditCard, ExternalLink } from "lucide-react";
import type { Metadata } from "next";
import { AddBinForm, BinAlerts } from "@/components/bin-tools";
import { BinList } from "@/components/bin-list";
import { CouponTabs } from "@/components/coupon-tabs";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { getCards } from "@/lib/coupons";
import { requireUser } from "@/lib/supabase/server";
import { timeAgo } from "@/lib/time";

export const metadata: Metadata = { title: "Tarjetas y BIN" };

export default async function TarjetasPage() {
  const user = await requireUser("/cupones/tarjetas");
  const { bins, promos, alertBanks, telegram } = await getCards(user.id);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Cupones" description="Los 6 primeros dígitos (BIN) y los descuentos con tarjetas que compartieron tus grupos." />
      <CouponTabs current="tarjetas" />

      <section aria-labelledby="bins" className="flex flex-col gap-3">
        <h2 id="bins" className="text-lg font-semibold tracking-tight">
          BIN de tarjetas <span className="font-normal text-muted-foreground">({bins.length})</span>
        </h2>
        {bins.length ? (
          <BinList
            items={bins.map((b) => ({
              id: b.id,
              bin: b.bin,
              bank: b.bank,
              stores: b.stores,
              benefit: b.benefit,
              type: b.type,
              tier: b.tier,
              yes: b.yes,
              no: b.no,
              mine: b.mine,
              groupYes: b.groupYes,
              groupNo: b.groupNo,
              seen: timeAgo(b.lastSeenAt),
              channel: b.channelTitle,
              url: b.messageUrl,
            }))}
          />
        ) : (
          <EmptyState icon={CreditCard} title="Sin BIN en los últimos 30 días" description="Aparecen solos cuando alguien comparte los primeros 6 dígitos de una tarjeta en tus grupos." />
        )}
        <AddBinForm />
        <BinAlerts banks={alertBanks} telegram={telegram} />
      </section>

      <section aria-labelledby="promos" className="flex flex-col gap-3">
        <h2 id="promos" className="text-lg font-semibold tracking-tight">
          Descuentos con tarjetas y bancos <span className="font-normal text-muted-foreground">({promos.length})</span>
        </h2>
        {promos.length ? (
          <ul className="grid gap-3 md:grid-cols-2">
            {promos.map((p) => (
              <li key={`${p.bank}|${p.store}|${p.benefit}`} className="flex flex-col gap-1.5 rounded-xl border bg-card p-4 shadow-soft">
                <p className="text-sm">
                  <span className="font-medium">{p.bank}</span>
                  {p.store && <span className="text-muted-foreground"> · {p.store}</span>}
                </p>
                <p className="text-sm [overflow-wrap:anywhere]">{p.benefit}</p>
                <p className="mt-auto flex items-center justify-between gap-2 pt-1 text-xs text-muted-foreground">
                  <span className="min-w-0 truncate">
                    {timeAgo(p.postedAt)} · {p.channelTitle}
                  </span>
                  {p.messageUrl && (
                    <a href={p.messageUrl} target="_blank" rel="noopener noreferrer" className="inline-flex shrink-0 items-center gap-1 hover:text-foreground">
                      Ver mensaje <ExternalLink aria-hidden className="size-3" />
                    </a>
                  )}
                </p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">Tus grupos no han publicado descuentos con tarjetas en los últimos 14 días.</p>
        )}
      </section>

      <p className="text-xs text-muted-foreground">
        Los números los comparte la gente en tus grupos y en Odum: mira la fecha, porque los antiguos pueden fallar. Si el banco está equivocado, corrígelo en la misma tarjeta. Si pruebas uno, marca si funcionó.
      </p>
    </div>
  );
}
