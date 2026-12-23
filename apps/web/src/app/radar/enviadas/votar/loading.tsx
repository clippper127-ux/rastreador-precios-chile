import { PageSkeleton } from "@/components/page-skeleton";

export default function Loading() {
  return (
    <div className="mx-auto w-full max-w-xl">
      <PageSkeleton cards={1} columns={1} label="Eligiendo ofertas para votar…" />
    </div>
  );
}
