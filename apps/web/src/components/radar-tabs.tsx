import { Radio, Send } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils";

/** Pestañas del Radar: lo que se está leyendo y lo que el bot ya mandó. */
export function RadarTabs({ current }: { current: "radar" | "enviadas" }) {
  const tabs = [
    { id: "radar", href: "/radar", label: "Radar", icon: Radio },
    { id: "enviadas", href: "/radar/enviadas", label: "Enviadas al bot", icon: Send },
  ] as const;
  return (
    <nav aria-label="Secciones del radar" className="-mt-4 mb-2 flex gap-1 rounded-full border bg-muted/50 p-1 sm:w-fit">
      {tabs.map(({ id, href, label, icon: Icon }) => (
        <Link
          key={id}
          href={href}
          aria-current={current === id ? "page" : undefined}
          className={cn(
            "flex flex-1 items-center justify-center gap-1.5 rounded-full px-2 py-1.5 text-sm font-medium whitespace-nowrap transition-colors sm:flex-none sm:px-4",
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
