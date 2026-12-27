import { CardSkeleton, LoadingLabel } from "@/components/page-skeleton";
import { SearchTabs } from "@/components/search-tabs";

export default function Loading() {
  return (
    <div role="status" className="flex flex-col gap-6">
      <SearchTabs current="remedios" />
      <LoadingLabel>Cargando el comparador de remedios…</LoadingLabel>
      <CardSkeleton />
    </div>
  );
}
