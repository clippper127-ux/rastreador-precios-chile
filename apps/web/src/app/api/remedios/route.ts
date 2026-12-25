import { CATALOG_PHARMACIES, medicineWords, type MedicineOffer } from "@rastreador/core";
import { searchCatalog } from "@rastreador/db/pharmacy-catalog";
import { searchPharmacies } from "@rastreador/db/store-search";
import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getUser } from "@/lib/supabase/server";
import { takeRateLimit } from "@/lib/track";

/*
 * Buscar un remedio: POST { query }. Es una dirección fija y no una "server action" porque esas cambian en cada
 * publicación, y una pestaña abierta desde antes quedaba sin poder buscar. Va por POST (no en la dirección) para que el
 * remedio no quede en registros ni en el historial.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export interface PharmacyAnswer {
  query: string;
  found: { store: string; offers: MedicineOffer[] }[];
  /** `limited`: se acabó el cupo de este minuto, no es falla de la farmacia. */
  failed: { store: string; limited: boolean; detail?: string }[];
}

const json = (body: PharmacyAnswer | { error: string }, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: NextRequest) {
  const user = await getUser();
  if (!user) return json({ error: "Tu sesión se cerró. Recarga la página para entrar de nuevo." }, 401);
  const body = (await request.json().catch(() => null)) as { query?: unknown } | null;
  const query = (typeof body?.query === "string" ? body.query : "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!medicineWords(query).length) return json({ error: "Escribe el nombre del remedio, por ejemplo: losartán 50 mg." }, 400);
  if (!(await takeRateLimit(db(), `remedios:${user.id}`, 12, 60))) return json({ error: "Hiciste muchas búsquedas seguidas. Espera un minuto." }, 429);
  const [live, catalog] = await Promise.all([
    searchPharmacies(db(), query),
    searchCatalog(db(), query).catch((err: Error) => {
      console.warn("Catálogo de farmacias:", err.message.split("\n")[0]!.slice(0, 80));
      return CATALOG_PHARMACIES.map((p) => ({ store: p.name, ok: false, limited: false, detail: undefined, offers: [] }));
    }),
  ]);
  const all = [...live, ...catalog.map((c) => ({ limited: false, detail: undefined, ...c }))];
  return json({
    query,
    found: all.filter((x) => x.ok).map(({ store, offers }) => ({ store, offers })),
    failed: all.filter((x) => !x.ok).map(({ store, limited, detail }) => ({ store, limited, detail })),
  });
}
