import { describe, expect, it } from "vitest";
import { benefitDays, benefitsOn, bestBenefitPrice, chileDate, nextDays, PHARMACY_BENEFITS } from "./pharmacy-benefits";

const ids = (date: string, groups?: string[]) => benefitsOn(date, groups).valid.map((b) => b.id);

describe("descuentos de farmacias", () => {
  it("la fecha es la de Chile", () => {
    expect(chileDate(new Date("2026-12-26T01:00:00Z"))).toBe("2026-12-25");
    expect(nextDays("2026-12-25").map((d) => d.name).slice(0, 3)).toEqual(["viernes", "sábado", "domingo"]);
  });
  it("cada uno en su día", () => {
    // Lunes 28: Club, Banco de Chile y CMR. Martes 29: ninguno de los tres.
    expect(ids("2026-12-28")).toEqual(expect.arrayContaining(["cv-club", "cv-chile", "ah-cmr"]));
    expect(ids("2026-12-29")).not.toEqual(expect.arrayContaining(["cv-club"]));
    expect(ids("2026-12-28", ["Banco Falabella"])).toEqual(["ah-cmr"]);
    expect(benefitDays(PHARMACY_BENEFITS.find((b) => b.id === "ah-cmr")!)).toBe("sábado, domingo y lunes");
  });
  it("un descuento vencido no cuenta como vigente, y a los dos meses se olvida", () => {
    expect(ids("2027-01-04")).not.toContain("cv-chile");
    expect(benefitsOn("2027-01-04").expired.map((b) => b.id)).toContain("cv-chile");
    expect(benefitsOn("2027-03-29").expired).toEqual([]);
  });
  it("precio estimado: sobre el precio de lista, con tope, y solo si mejora la oferta", () => {
    expect(bestBenefitPrice("Cruz Verde", 8020, 7218, [], "2026-12-25")).toMatchObject({ price: 6015, date: "2026-12-28", today: false, benefit: { id: "cv-chile" } });
    expect(bestBenefitPrice("Cruz Verde", 8020, 7218, ["Clubes gratis"], "2026-12-25")).toMatchObject({ price: 6416, benefit: { id: "cv-club" } });
    expect(bestBenefitPrice("Cruz Verde", 8020, 5000, [], "2026-12-25")).toBeUndefined();
    // 40% de 60.000 son 24.000, pero el tope es 15.000; con CMR 25% también son 15.000.
    expect(bestBenefitPrice("Farmacias Ahumada", 60_000, 60_000, ["Banco Ripley"], "2026-12-25")).toMatchObject({ price: 45_000, today: true });
    // CMR no vale desde $90.000.
    expect(bestBenefitPrice("Farmacias Ahumada", 95_000, 95_000, ["Banco Falabella"], "2026-12-25")).toBeUndefined();
    // Un descuento en productos seleccionados no promete un precio.
    expect(bestBenefitPrice("Salcobrand", 10_000, 10_000, [], "2026-12-25")).toBeUndefined();
  });
  it("datos bien formados", () => {
    expect(new Set(PHARMACY_BENEFITS.map((b) => b.id)).size).toBe(PHARMACY_BENEFITS.length);
    for (const b of PHARMACY_BENEFITS) {
      expect(b.source).toMatch(/^https:\/\//);
      if (b.until) expect(b.until).toMatch(/^\d{4}-\d\d-\d\d$/);
    }
  });
});
