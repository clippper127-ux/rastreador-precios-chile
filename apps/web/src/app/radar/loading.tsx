import { PageSkeleton } from "@/components/page-skeleton";

export default function Loading() {
  return <PageSkeleton columns={1} label="Cargando las ofertas de tus grupos…" />;
}
