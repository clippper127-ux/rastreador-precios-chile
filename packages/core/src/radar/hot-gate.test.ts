import { describe, expect, it } from "vitest";
import { hotGate, HOT_LEVELS } from "./hot";

const base = { ageMin: 5, score: 5, bornScore: 5, level: HOT_LEVELS[2], used24h: 0, used6h: 0, channel1h: 0 };

describe("hotGate", () => {
  it("fresca y buena: sale", () => expect(hotGate(base)).toBe(true));
  it("frenada por un tope, no llega horas después", () => {
    expect(hotGate({ ...base, channel1h: 2 })).toBe(false);
    expect(hotGate({ ...base, ageMin: 140 })).toBe(false);
  });
  it("la que destacó por el grupo tiene más plazo, pero no toda la tarde", () => {
    expect(hotGate({ ...base, bornScore: 2, ageMin: 100 })).toBe(true);
    expect(hotGate({ ...base, bornScore: 2, ageMin: 200 })).toBe(false);
  });
  it("reparte en el día", () => {
    expect(hotGate({ ...base, used6h: 4 })).toBe(false);
    expect(hotGate({ ...base, used24h: 10 })).toBe(false);
  });
  it("la excepcional pasa con el tope lleno, con límite y solo si está fresca", () => {
    const top = { ...base, score: 8, bornScore: 8, used24h: 10, used6h: 6, channel1h: 2 };
    expect(hotGate(top)).toBe(true);
    expect(hotGate({ ...top, used24h: 15 })).toBe(false);
    expect(hotGate({ ...top, ageMin: 60 })).toBe(false);
  });
});
