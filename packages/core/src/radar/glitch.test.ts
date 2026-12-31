import { describe, expect, it } from "vitest";
import { hotScore, isPriceGlitch } from "./hot";

const today = new Date("2026-12-31T15:00:00Z");
const daysAgo = (n: number) => new Date(today.getTime() - n * 86_400_000);

describe("error de precio evidente", () => {
  it("televisor a $1 y producto de $90 mil a $2.990", () => {
    expect(isPriceGlitch({ text: 'Smart TV 55"\n$439.990 -> $1', prices: [439990, 1] })).toBe(true);
    expect(isPriceGlitch({ text: "Freidora\n$89.990 -> $2.990", prices: [89990, 2990] })).toBe(true);
  });
  it("un precio anterior inventado no es un error", () => {
    expect(isPriceGlitch({ text: "Smartwatch\n$4.990.000 -> $129.990", prices: [4990000, 129990] })).toBe(false);
  });
  it("si ya estuvo a ese precio en el historial propio, no suma", () => {
    const p = { text: "Freidora\n$89.990 -> $2.990", prices: [89990, 2990], discountPct: 97, flags: [], today };
    const known = [{ at: daysAgo(40), price: 2990 }, { at: daysAgo(20), price: 3490 }];
    expect(hotScore(p).score).toBeGreaterThanOrEqual(8);
    expect(hotScore({ ...p, known }).score).toBeLessThan(5);
    expect(hotScore({ ...p, known: [known[0]!] }).reasons.join()).not.toContain("casi seguro");
    expect(hotScore({ ...p, known: [{ at: daysAgo(40), price: 79990 }] }).reasons.join()).toContain("casi seguro");
  });
});

describe("ahorro comprobado", () => {
  const text = "Cafetera Oster\n$99.990 -> $39.990";
  const prices = [99990, 39990];
  it("con historial antiguo da los pesos; sin historial o genérico, no", () => {
    const known = [{ at: daysAgo(60), price: 89990 }, { at: daysAgo(30), price: 79990 }];
    expect(hotScore({ text, prices, discountPct: 60, flags: [], today, known }).saved).toBe(40000);
    expect(hotScore({ text, prices, discountPct: 60, flags: [], today }).saved).toBeUndefined();
    expect(hotScore({ text: `Genérico ${text}`, prices, discountPct: 60, flags: [], today, known }).saved).toBeUndefined();
  });
});
