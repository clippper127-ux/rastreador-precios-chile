import { PageSkeleton } from "@/components/page-skeleton";

export default function Loading() {
  return <PageSkeleton columns={3} label="Cargando tus productos…" />;
}
