import { describe, expect, it } from "vitest";
import { BIG_SAVING, buildTaste, dealId, isRepeatDeal, sameDeal, tasteScore } from "./taste";

const deal = (text: string, url?: string, prices: number[] = []) => dealId({ text, storeLinks: url ? [{ url }] : [], links: [], prices });

describe("ofertas repetidas", () => {
  const a = deal("🔥 Paris ⚠️ Zapatilla Vans Old Skool Negra a $29.990", undefined, [29990]);
  it("mismo producto con otro texto u otro canal", () => {
    expect(isRepeatDeal(deal("CORRAN!! Zapatillas Vans Old Skool negra 50% $29.990 en Falabella", undefined, [29990]), [a])).toBe(true);
  });
  it("vuelve a contar si bajó 5 % o más", () => {
    expect(isRepeatDeal(deal("Zapatilla Vans Old Skool Negra $24.990", undefined, [24990]), [a])).toBe(false);
    expect(isRepeatDeal(deal("Zapatilla Vans Old Skool Negra $29.500", undefined, [29500]), [a])).toBe(true);
  });
  it("mismo link = mismo producto; modelos con otro número no", () => {
    expect(sameDeal(deal("Mira esto", "https://p.cl/1"), deal("Oferta", "https://p.cl/1"))).toBe(true);
    expect(sameDeal(deal("Samsung Galaxy S24 256GB"), deal("Samsung Galaxy S25 256GB"))).toBe(false);
    expect(sameDeal(deal("Notebook Lenovo Ideapad"), deal("Silla gamer ergonómica"))).toBe(false);
  });
});

describe("gustos", () => {
  const taste = buildTaste(
    [
      { text: "Labial Maybelline mate", vote: -1 },
      { text: "Shampoo Pantene 400ml", vote: -1 },
      { text: "Audífonos Sony inalámbricos", vote: 1 },
    ],
    ["PlayStation 5"],
  );
  it("baja lo que se rechaza y lo ajeno; sube lo que gusta", () => {
    expect(tasteScore("Labial Maybelline mate rojo", taste).score).toBeLessThanOrEqual(-7);
    expect(tasteScore("Perfume Carolina Herrera", taste).score).toBeLessThanOrEqual(-3);
    expect(tasteScore("Audífonos Sony inalámbricos WH", taste).score).toBeGreaterThan(0);
    expect(tasteScore("Monitor LG 27", taste).score).toBe(0);
    expect(tasteScore("Sábanas king", taste).score).toBe(-2);
    // Ahorro grande y comprobado: pasa aunque no sea de lo suyo; lo que rechazó sigue restando.
    expect(tasteScore("Sábanas king", taste, true, BIG_SAVING).score).toBe(0);
    expect(tasteScore("Sábanas king", taste, true, BIG_SAVING - 1).score).toBe(-2);
    expect(tasteScore("Perfume Carolina Herrera", taste, true, 100_000).score).toBeLessThanOrEqual(-3);
  });
  it("sin votos ni seguidos no cambia nada", () => expect(tasteScore("Sábanas king", buildTaste([], [])).score).toBe(0));
});
