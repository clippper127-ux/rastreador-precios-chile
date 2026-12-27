import { describe, expect, it } from "vitest";
import { huntQueries, mergeHunt, mergePromos, type HuntItem } from "./coupon-hunt";
import { cleanBenefit, huntPlaces, huntStoreName, huntSummary, splitCoupons } from "./hunt-summary";

const today = "2026-12-26";
const src = { kind: "telegram" as const, title: "grupo", date: "2026-12-23", works: null };
const number: HuntItem = { type: "campana", bank: "BCI", bins: ["456780"], store: "palumbo", benefit: "Descuento bancario", source: src };
const old: HuntItem = { code: "ECNM8", store: "Palumbo", benefit: "20%", validUntil: "2026-04-30", source: { ...src, kind: "oficial" } };
const live: HuntItem = { type: "campana", bank: "BCI", store: "Palumbo", benefit: "20% de descuento", validUntil: "2026-12-31", source: { ...src, kind: "banco" } };

describe("huntSummary", () => {
  it("los números de tarjetas y los códigos vencidos no cuentan como descuento", () => {
    expect(huntSummary([number, old], "Palumbo", today)).toEqual({
      tone: "none",
      title: "No encontramos descuentos vigentes para Palumbo",
      codes: "Ninguno vigente (1 vencido)",
      cards: "Ninguno",
      numbers: 1,
    });
  });
  it("con una campaña vigente lo dice en el título", () => {
    expect(huntSummary([number, live], "Palumbo", today)).toMatchObject({ tone: "found", title: "Encontramos 1 posible descuento para Palumbo", cards: "1 probable" });
  });
  it("mientras busca no dice que no hay", () => {
    expect(huntSummary([], "", today, true)).toMatchObject({ tone: "searching", title: "Buscando descuentos en las tiendas…", codes: "Todavía ninguno" });
  });
});

it("cleanBenefit: descarta los restos de mensajes que no dicen el descuento", () => {
  expect([")", "💛", ", te queda en:", "y pagan con mercado pago", "y pagan con banco Security queda en $29.990", undefined].map(cleanBenefit)).toEqual(Array(6).fill(undefined));
  expect(cleanBenefit("🎟 20% off con Mach")).toBe("20% off con Mach");
  expect(cleanBenefit("$25.000 de descuento en compras desde $225.000")).toBe("$25.000 de descuento en compras desde $225.000");
});

it("splitCoupons: primero el confirmado, después los que dicen de cuánto son; los dudosos al final", () => {
  const c = (code: string, benefit: string, works: boolean | null = null, date = "2026-12-22"): HuntItem => ({ code, store: "X", benefit, source: { ...src, date, works } });
  const { best, rest } = splitCoupons(mergeHunt([c("SINDATO", ")"), c("CON10", "10% de descuento"), c("PROBADO", "💛", true), c("VIEJO", "5% de descuento", null, "2026-09-01")], today), 2);
  expect(best.map((x) => x.code)).toEqual(["PROBADO", "CON10"]);
  expect(rest.map((x) => x.code)).toEqual(["SINDATO", "VIEJO"]);
});

it("la rebaja de un producto no es un descuento del banco", () => {
  expect(mergePromos([{ ...live, benefit: "Zapatilla $64.990 -> $26.990 (58%)" } as HuntItem], today)).toEqual([]);
});

it("huntStoreName: usa la forma escrita por una fuente o pone mayúsculas", () => {
  expect(huntStoreName("palumbo", [number, old])).toBe("Palumbo");
  expect(huntStoreName("mercado libre", [])).toBe("Mercado Libre");
  expect(huntStoreName("PedidosYa", [])).toBe("PedidosYa");
});

it("huntPlaces: un renglón por lugar, con el último intento y sin nombres técnicos", () => {
  const log = ["Radar: 12 campañas", "Bancos, billeteras y apps: ninguna IA respondió", "Internet: se llegó al límite", "Telegram: falló", "Bancos, billeteras y apps: nada (Tavily + Gemini, 11 páginas)"];
  expect(huntPlaces(log.map((text) => ({ text })))).toEqual([
    { place: "Tus canales y grupos del Radar", ok: true },
    { place: "Bancos, billeteras y apps", ok: true },
    { place: "Otros chats y canales de Telegram", ok: false },
  ]);
});

it("los descuentos de bancos se buscan para toda la tienda, aunque se pida un producto", () => {
  expect(huntQueries("bancos", "Palumbo", "cera", today)[0]).toBe("Palumbo descuento pagando con tarjeta banco diciembre 2026");
  expect(huntQueries("bancos", "", "zapatillas", today)[0]).toContain("zapatillas");
});
