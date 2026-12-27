import { describe, expect, it } from "vitest";
import type { HuntItem } from "./coupon-hunt";
import { huntPlaces, huntStoreName, huntSummary } from "./hunt-summary";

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
    expect(huntSummary([number, live], "Palumbo", today)).toMatchObject({ tone: "found", title: "Encontramos 1 descuento para Palumbo", cards: "1 vigente" });
  });
  it("mientras busca no dice que no hay", () => {
    expect(huntSummary([], "", today, true)).toMatchObject({ tone: "searching", title: "Buscando descuentos en las tiendas…", codes: "Todavía ninguno" });
  });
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
