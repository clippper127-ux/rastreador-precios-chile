import { describe, expect, it } from "vitest";
import { dealCard } from "./card";
import { blockedByFilters, dealCategories } from "./categories";
import { hotScore } from "./hot";

// Formato real de un canal (ene 2027): no se avisó porque "belleza" estaba silenciada y "Jean" parecía ropa.
const text = `🤖 🐰#Falabella ✨💰 Dscto. 69%
JEAN PAUL GAULTIER Perfume Hombre Le Beau Edt 125Ml | 🔍

$140.990 ->  $42.990 (69%)

Historial 📊
$91.990 - 25/12/2026
$140.990 - 02/12/2026
$91.990 - 23/11/2026

VER PRODUCTO 👀`;
const f = (exclude: string[], include: string[] = []) => ({ include, exclude, blockWords: [] });

describe("perfumes", () => {
  it("son su propia categoría, también con marcas que parecen otra cosa", () => {
    for (const t of [text, "Carolina Herrera Good Girl EDP 80 ml", "Lattafa Eau de Parfum", "Colonia Nenuco"]) expect(dealCategories(t)).toEqual(["perfumes"]);
  });
  it("una crema o un detergente con olor no lo son", () => {
    expect(dealCategories("Crema corporal sin perfume")).toEqual(["belleza"]);
    expect(dealCategories("Detergente líquido fragancia lavanda")).toEqual(["supermercado"]);
    expect(dealCategories("Jeans mujer")).toEqual(["ropa"]);
  });
  it("silenciar belleza o ropa no los esconde; silenciar perfumes sí", () => {
    expect(blockedByFilters(text, f(["belleza", "ropa"])).blocked).toBe(false);
    expect(blockedByFilters(text, f(["perfumes"])).blocked).toBe(true);
    expect(blockedByFilters(text, f([], ["belleza"])).blocked).toBe(false);
  });
  it("el de la captura califica: $49.000 bajo su mejor precio", () => {
    const c = dealCard({ text });
    const r = hotScore({ text, prices: [140990, 42990, 91990], discountPct: 69, flags: [], today: new Date("2027-01-01T09:00:00Z"), hasLink: true });
    expect([c.now, c.before, r.saved]).toEqual([42990, 140990, 49000]);
    expect(r.score).toBeGreaterThanOrEqual(5);
  });
});
