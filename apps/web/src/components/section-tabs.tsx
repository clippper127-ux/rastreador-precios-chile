import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils";

export interface SectionTab {
  id: string;
  href: string;
  label: string;
  icon: LucideIcon;
}

/** Pestañas dentro de una sección del menú (Buscar, Cupones). */
export function SectionTabs({ label, tabs, current, className }: { label: string; tabs: readonly SectionTab[]; current: string; className?: string }) {
  return (
    <nav aria-label={label} className={cn("flex gap-1 rounded-full border bg-muted/50 p-1 sm:w-fit", className)}>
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
