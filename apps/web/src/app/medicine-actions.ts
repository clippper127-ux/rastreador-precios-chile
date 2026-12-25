"use server";

import { CATALOG_PHARMACIES, medicineWords, type MedicineOffer } from "@rastreador/core";
import { searchCatalog } from "@rastreador/db/pharmacy-catalog";
import { searchPharmacies } from "@rastreador/db/store-search";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { getUser } from "@/lib/supabase/server";
import { takeRateLimit } from "@/lib/track";

export interface PharmacyAnswer {
  query: string;
  found: { store: string; offers: MedicineOffer[] }[];
  failed: string[];
}

/** Va por POST (no en la dirección) para que el remedio buscado no quede en registros ni en el historial. */
export async function findMedicine(raw: string): Promise<PharmacyAnswer | { error: string }> {
  const user = await getUser();
  if (!user) redirect("/login?next=/remedios");
  const query = String(raw).replace(/\s+/g, " ").trim().slice(0, 80);
  if (!medicineWords(query).length) return { error: "Escribe el nombre del remedio, por ejemplo: losartán 50 mg." };
  if (!(await takeRateLimit(db(), `remedios:${user.id}`, 12, 60))) return { error: "Hiciste muchas búsquedas seguidas. Espera un minuto." };
  const [live, catalog] = await Promise.all([
    searchPharmacies(db(), query),
    searchCatalog(db(), query).catch((err: Error) => {
      console.warn("Catálogo de farmacias:", err.message.split("\n")[0]!.slice(0, 80));
      return CATALOG_PHARMACIES.map((p) => ({ store: p.name, ok: false, offers: [] }));
    }),
  ]);
  const all = [...live, ...catalog];
  return { query, found: all.filter((x) => x.ok).map(({ store, offers }) => ({ store, offers })), failed: all.filter((x) => !x.ok).map((x) => x.store) };
}
