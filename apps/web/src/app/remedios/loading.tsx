import { CardSkeleton, LoadingLabel } from "@/components/page-skeleton";

export default function Loading() {
  return (
    <div role="status" className="flex flex-col gap-4">
      <LoadingLabel>Cargando el comparador de remedios…</LoadingLabel>
      <CardSkeleton />
    </div>
  );
}
