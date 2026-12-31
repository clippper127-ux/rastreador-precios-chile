import { formatCLP } from "@rastreador/core";
import type { ProductCoupon } from "@rastreador/db/product-coupons";
import { CopyCodeButton } from "@/components/copy-code-button";
import { timeAgo } from "@/lib/time";

/** Un cupón que puede servir para un producto seguido: código para copiar, tienda, qué da y hace cuánto salió. */
export function CouponLine({ c }: { c: ProductCoupon }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <p className="font-mono text-sm font-semibold break-all select-all">{c.code}</p>
        <p className="text-sm">
          {c.store}: <span className="[overflow-wrap:anywhere]">{c.benefit.slice(0, 110)}</span>
        </p>
        <p className="text-xs text-muted-foreground">
          {c.minPurchase ? `Compra mínima ${formatCLP(c.minPurchase)} · ` : ""}
          {timeAgo(c.lastSeenAt)}
        </p>
      </div>
      <CopyCodeButton code={c.code} />
    </div>
  );
}
