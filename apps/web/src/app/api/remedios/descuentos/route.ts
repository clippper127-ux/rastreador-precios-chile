import { bannerWhen, chileDate, fonasaFor, medicineWords, type BannerDeal, type FonasaPrice } from "@rastreador/core";
import { loadBannerUrls, loadFonasa, readBanner, telegramFinds, type TelegramFind } from "@rastreador/db/pharmacy-finds";
import { unstable_cache } from "next/cache";
import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getUser } from "@/lib/supabase/server";
import { takeRateLimit } from "@/lib/track";

/*
 * Descuentos para el remedio que se está buscando. Va aparte de la comparación para no demorarla: leer un banner nuevo
 * con la IA toma unos segundos. Cada imagen se lee una sola vez, y las páginas de Ahumada, cada pocas horas.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export interface MedicineFinds {
  fonasa: FonasaPrice[];
  banners: (BannerDeal & { when: "today" | "soon" })[];
  offers: TelegramFind[];
  tips: TelegramFind[];
  /** Lo que no se pudo consultar ahora. */
  missing: string[];
}

const fonasa = unstable_cache(loadFonasa, ["remedios-fonasa-1"], { revalidate: 12 * 3600 });
const bannerUrls = unstable_cache(loadBannerUrls, ["remedios-portada-1"], { revalidate: 3 * 3600 });
// La fecha no va en la clave: la misma imagen no se vuelve a leer cada día.
const banner = (url: string) => unstable_cache(() => readBanner(db(), url, chileDate()), ["remedios-banner-1", url], { revalidate: 14 * 86_400 })();

/** De a tres, para no chocar con el límite por minuto de las IAs gratis. Lo que falle se reintenta después. */
async function banners(): Promise<{ deals: MedicineFinds["banners"]; ok: boolean }> {
  const queue = await bannerUrls();
  const today = chileDate();
  const all: BannerDeal[] = [];
  let failed = 0;
  let next = 0;
  const work = async () => {
    // Dos fallas seguidas: la IA llegó a su límite, no se insiste.
    while (next < queue.length && failed < 2) {
      const url = queue[next++]!;
      await banner(url).then(
        (d) => all.push(...d),
        (err: Error) => {
          failed++;
          console.warn("[remedios]", err.message.slice(0, 160));
        },
      );
    }
  };
  await Promise.all([work(), work(), work()]);
  const seen = new Set<string>();
  const deals = all.flatMap((b) => {
    const when = bannerWhen(b, today);
    const key = `${b.who}|${b.percent}|${b.days.join()}`;
    if (!when || seen.has(key)) return [];
    seen.add(key);
    return [{ ...b, when }];
  });
  return { deals: deals.sort((a, b) => Number(a.when === "soon") - Number(b.when === "soon") || (b.percent ?? 0) - (a.percent ?? 0)), ok: !failed };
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
    soft("la portada de Ahumada", banners(), { deals: [], ok: true }),
    soft("Telegram", telegramFinds(db(), user.id, query), { offers: [], tips: [] }),
  ]);
  if (!front.ok) missing.push("algunos banners de Ahumada");
  return json({ fonasa: fonasaFor(rows, query).slice(0, 30), banners: front.deals, ...telegram, missing });
}
