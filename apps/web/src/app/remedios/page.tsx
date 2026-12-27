import type { Metadata } from "next";
import { MedicineCompare } from "@/components/medicine-compare";
import { PageHeader } from "@/components/page-header";
import { SearchTabs } from "@/components/search-tabs";
import { requireUser } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Comparar remedios" };
export const maxDuration = 60;

export default async function RemediosPage() {
  await requireUser("/remedios");
  return (
    <div className="flex flex-col gap-6">
      <SearchTabs current="remedios" />
      <PageHeader title="Comparar remedios" description="Compara la misma dosis y el mismo formato entre farmacias, por precio de cada comprimido." />
      <MedicineCompare />
      <div className="flex flex-col gap-2 text-xs text-muted-foreground">
        <p>
          Solo compara precios: no es consejo médico. Antes de cambiar de marca, dosis o formato, pregunta a tu médico o químico farmacéutico. Muchos remedios piden receta. Confirma
          el precio y el stock en la farmacia.
        </p>
        <p>
          No pude comprobar que cada farmacia esté autorizada para vender por internet. Revísalo en la{" "}
          <a href="https://www.ispch.gob.cl/anamed/comercio-electronico-de-medicamentos/" target="_blank" rel="noopener noreferrer" className="text-brand underline-offset-4 hover:underline">
            lista oficial del ISP
          </a>{" "}
          antes de comprar.
        </p>
        <p>Los remedios que buscas no se guardan en la app.</p>
      </div>
    </div>
  );
}
