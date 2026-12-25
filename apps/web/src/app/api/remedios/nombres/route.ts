import { medicineNames } from "@rastreador/core";
import { catalogTitles } from "@rastreador/db/pharmacy-catalog";
import { unstable_cache } from "next/cache";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getUser } from "@/lib/supabase/server";

/** Los nombres cambian poco: la base se lee como mucho cada 12 horas, no por cada persona. */
const names = unstable_cache(async () => medicineNames(await catalogTitles(db())), ["remedios-nombres-1"], { revalidate: 12 * 3600 });

/** Lista completa para sugerir al escribir. Se filtra en el navegador, así lo que se escribe no viaja. */
export async function GET() {
  if (!(await getUser())) return NextResponse.json([], { status: 401, headers: { "Cache-Control": "no-store" } });
  return NextResponse.json(await names(), { headers: { "Cache-Control": "private, max-age=43200" } });
}
