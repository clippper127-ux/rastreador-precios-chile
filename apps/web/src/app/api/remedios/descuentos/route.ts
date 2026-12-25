import { bannerWhen, chileDate, fonasaFor, medicineWords, type BannerDeal, type FonasaPrice } from "@rastreador/core";
import { currentBannerDeals, loadFonasa, telegramFinds, type TelegramFind } from "@rastreador/db/pharmacy-finds";
import { unstable_cache } from "next/cache";
import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getUser } from "@/lib/supabase/server";
import { takeRateLimit } from "@/lib/track";

/* Descuentos para el remedio que se está buscando. Va aparte de la comparación para no demorarla. */
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export type FrontDeal = BannerDeal & { when: "today" | "soon" };

export interface MedicineFinds {
  fonasa: FonasaPrice[];
  /** Por farmacia: lo que anuncia su portada, primero lo que vale hoy. */
  fronts: { pharmacy: string; deals: FrontDeal[] }[];
  offers: TelegramFind[];
  tips: TelegramFind[];
  /** Lo que no se pudo consultar ahora. */
  missing: string[];
}

const fonasa = unstable_cache(loadFonasa, ["remedios-fonasa-1"], { revalidate: 12 * 3600 });

async function fronts(): Promise<MedicineFinds["fronts"]> {
  const today = chileDate();
  const by = new Map<string, Map<string, FrontDeal>>();
  for (const { pharmacy, deals } of await currentBannerDeals(db())) {
    const mine = by.get(pharmacy) ?? new Map<string, FrontDeal>();
    by.set(pharmacy, mine);
    for (const d of deals) {
      const when = bannerWhen(d, today);
      const key = `${d.who}|${d.percent}|${d.days.join()}`;
      if (when && !mine.has(key)) mine.set(key, { ...d, when });
    }
  }
  return [...by]
    .filter(([, m]) => m.size)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([pharmacy, m]) => ({ pharmacy, deals: [...m.values()].sort((a, b) => Number(a.when === "soon") - Number(b.when === "soon") || (b.percent ?? 0) - (a.percent ?? 0)) }));
}

const json = (body: MedicineFinds | { error: string }, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: NextRequest) {
  const user = await getUser();
  if (!user) return json({ error: "Tu sesión se cerró." }, 401);
  const body = (await request.json().catch(() => null)) as { query?: unknown } | null;
  const query = (typeof body?.query === "string" ? body.query : "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!medicineWords(query).length) return json({ error: "Falta el remedio." }, 400);
  if (!(await takeRateLimit(db(), `descuentos:${user.id}`, 15, 60))) return json({ error: "Muchas búsquedas seguidas." }, 429);
  const missing: string[] = [];
  const soft = <T,>(name: string, p: Promise<T>, empty: T) =>
    p.catch((err: Error) => {
      console.warn("[remedios]", name, err.message.split("\n")[0]!.slice(0, 120));
      missing.push(name);
      return empty;
    });
  const [rows, front, telegram] = await Promise.all([
    soft("los precios Fonasa", fonasa(), []),
    soft("las portadas de las farmacias", fronts(), []),
    soft("Telegram", telegramFinds(db(), user.id, query), { offers: [], tips: [] }),
  ]);
  return json({ fonasa: fonasaFor(rows, query).slice(0, 30), fronts: front, ...telegram, missing });
}
