import { PageSkeleton } from "@/components/page-skeleton";

export default function Loading() {
  return <PageSkeleton cards={4} label="Cargando el historial de precios…" />;
}
