import { describe, expect, it } from "vitest";
import { blockedByFilters, blockedWord, categoryNamed, dealCategories } from "./categories";
import { dealId } from "./taste";
import { findWaves, type WaveDeal } from "./waves";

const names = ["Armani Code", "Dior Sauvage", "Versace Eros", "Carolina Herrera 212", "Lattafa Asad", "Paco Rabanne Invictus", "Azzaro Wanted"];
const deal = (title: string, postId: number, saved = 20_000 + postId): WaveDeal => ({
  postId,
  saved,
  cats: dealCategories(title),
  deal: dealId({ text: `${title}\n$90.000 -> $30.000`, storeLinks: [], links: [], prices: [90000, 30000] }),
});
const perfumes = names.map((n, i) => deal(`Perfume ${n} Edt 100 ml`, i));

describe("tandas", () => {
  it("junta las del mismo tipo, de mayor a menor ahorro", () => {
    const [w, ...rest] = findWaves([...perfumes, deal("Taladro Bosch", 50)]);
    expect(rest).toEqual([]);
    expect([w!.cat, w!.total, w!.best[0]!.postId]).toEqual(["perfumes", 7, 6]);
  });
  it("las copias en otros canales cuentan una vez, y lo ya avisado no cuenta", () => {
    const copies = Array.from({ length: 9 }, (_, i) => deal("Perfume Armani Code Edt 100 ml", i));
    expect(findWaves(copies)).toEqual([]);
    expect(findWaves(perfumes, perfumes.slice(0, 2).map((p) => p.deal))).toEqual([]);
  });
});

describe("categoría que siempre se muestra", () => {
  const f = { include: [], exclude: [], blockWords: ["mujer"] };
  it("pasa aunque traiga una palabra bloqueada; lo demás no", () => {
    expect(blockedByFilters("Perfume mujer Edp 80 ml", { ...f, always: ["perfumes"] }).blocked).toBe(false);
    expect(blockedByFilters("Chaqueta mujer", { ...f, always: ["perfumes"] }).blocked).toBe(true);
    expect(blockedByFilters("Perfume mujer", { ...f, exclude: ["perfumes"], always: ["perfumes"] }).blocked).toBe(true);
    expect([blockedWord("Perfume mujer", ["mujer"], ["perfumes"]), blockedWord("Perfume mujer", ["mujer"])]).toEqual([undefined, "mujer"]);
  });
  it("reconoce la categoría por su nombre", () => {
    expect(["perfumes", "perfume", "Juguetes", "peluche"].map(categoryNamed)).toEqual(["perfumes", "perfumes", "juguetes", undefined]);
  });
});
