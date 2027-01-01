import type { Metadata } from "next";
import { headers } from "next/headers";
import { PageHeader } from "@/components/page-header";
import { PhoneReader } from "@/components/phone-reader";
import { requireUser } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Leer precios desde el celular" };

export default async function LeerPage() {
  await requireUser("/leer");
  const h = await headers();
  const appUrl = `${h.get("x-forwarded-proto") ?? "http"}://${h.get("host") ?? "localhost:3000"}`;
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Leer precios desde el celular" description="Suma a la app el precio de la página que estás viendo, sin extensión." />
      <PhoneReader appUrl={appUrl} />
    </div>
  );
}
