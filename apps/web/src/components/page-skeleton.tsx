import { Loader2 } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** Lo que se ve mientras llega una página: el título, un aviso con texto y la forma del contenido. */
export function PageSkeleton({ label = "Cargando…", cards = 6, columns = 2, tabs = false }: { label?: string; cards?: number; columns?: 1 | 2 | 3; tabs?: boolean }) {
  return (
    <div role="status">
      <Skeleton className="mb-3 h-10 w-56 max-w-full" />
      <Skeleton className="mb-6 h-5 w-96 max-w-full" />
      {tabs && <Skeleton className="mb-6 h-10 w-full max-w-md rounded-full" />}
      <LoadingLabel>{label}</LoadingLabel>
      <div className={cn("grid gap-4", columns >= 2 && "md:grid-cols-2", columns === 3 && "lg:grid-cols-3")}>
        {Array.from({ length: cards }, (_, i) => (
          <CardSkeleton key={i} />
        ))}
      </div>
    </div>
  );
}

export function LoadingLabel({ children }: { children: React.ReactNode }) {
  return (
    <p className="mb-4 flex items-center gap-2 text-sm font-medium text-muted-foreground">
      <Loader2 aria-hidden className="size-4 animate-spin text-brand" />
      {children}
    </p>
  );
}

export function CardSkeleton() {
  return (
    <div aria-hidden className="rounded-xl border bg-card p-5 shadow-soft">
      <div className="flex gap-4">
        <Skeleton className="size-16 shrink-0 rounded-lg" />
        <div className="flex-1 space-y-2">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-6 w-28" />
        </div>
      </div>
      <Skeleton className="mt-4 h-9 w-full" />
    </div>
  );
}
