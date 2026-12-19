import { Radio, Sparkles } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils";

/** Pestañas de Cupones: los del Radar y el buscador profundo. */
export function CouponTabs({ current }: { current: "radar" | "buscar" }) {
  const tabs = [
    { id: "radar", href: "/cupones", label: "De tu Radar", icon: Radio },
    { id: "buscar", href: "/cupones/buscar", label: "Buscador profundo", icon: Sparkles },
  ] as const;
  return (
    <nav aria-label="Secciones de cupones" className="-mt-4 mb-2 flex gap-1 rounded-full border bg-muted/50 p-1 sm:w-fit">
      {tabs.map(({ id, href, label, icon: Icon }) => (
        <Link
          key={id}
          href={href}
          aria-current={current === id ? "page" : undefined}
          className={cn(
            "flex flex-1 items-center justify-center gap-1.5 rounded-full px-4 py-1.5 text-sm font-medium transition-colors sm:flex-none",
            current === id ? "bg-background text-foreground shadow-soft" : "text-muted-foreground hover:text-foreground",
          )}
        >
          <Icon aria-hidden className="size-4" />
          {label}
        </Link>
      ))}
    </nav>
  );
}
