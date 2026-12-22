import { CreditCard, Sparkles, Ticket } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils";

/** Pestañas de Cupones: los del Radar y el buscador profundo. */
export function CouponTabs({ current }: { current: "radar" | "tarjetas" | "buscar" }) {
  const tabs = [
    { id: "radar", href: "/cupones", label: "Códigos", icon: Ticket },
    { id: "tarjetas", href: "/cupones/tarjetas", label: "Tarjetas y BIN", icon: CreditCard },
    { id: "buscar", href: "/cupones/buscar", label: "Buscador", icon: Sparkles },
  ] as const;
  return (
    <nav aria-label="Secciones de cupones" className="-mt-4 mb-2 flex gap-1 rounded-full border bg-muted/50 p-1 sm:w-fit">
      {tabs.map(({ id, href, label, icon: Icon }) => (
        <Link
          key={id}
          href={href}
          prefetch
          aria-current={current === id ? "page" : undefined}
          className={cn(
            "flex flex-1 items-center justify-center gap-1.5 rounded-full px-2 py-1.5 text-sm font-medium whitespace-nowrap transition-colors sm:flex-none sm:px-4",
            current === id ? "bg-background text-foreground shadow-soft" : "text-muted-foreground hover:text-foreground",
          )}
        >
          <Icon aria-hidden className="hidden size-4 min-[400px]:block" />
          {label}
        </Link>
      ))}
    </nav>
  );
}
