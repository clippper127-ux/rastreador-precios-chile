import { PageSkeleton } from "@/components/page-skeleton";

export default function Loading() {
  return <PageSkeleton columns={2} label="Buscando en las tiendas…" />;
}
