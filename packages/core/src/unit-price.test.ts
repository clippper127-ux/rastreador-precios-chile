import { describe, expect, it } from "vitest";
import { formatUnitPrice, unitPriceFromTitle } from "./unit-price";

describe("unitPriceFromTitle", () => {
  it("litros y kilos", () => {
    expect(unitPriceFromTitle("Detergente líquido 3 L", 8990)).toEqual({ value: 2997, unit: "L", qty: 3000 });
    expect(unitPriceFromTitle("Arroz grado 1 1 kg", 1590)).toMatchObject({ value: 1590, unit: "kg" });
    expect(unitPriceFromTitle("Café molido 250 g", 4990)).toMatchObject({ value: 19960, unit: "kg" });
  });
  it("packs multiplican", () => {
    expect(unitPriceFromTitle("Cerveza pack 6 x 350 ml", 5990)).toMatchObject({ unit: "L", qty: 2100, value: 2852 });
  });
  it("solo unidades", () => {
    expect(unitPriceFromTitle("Pañales talla G 50 un", 12990)).toEqual({ value: 260, unit: "un", qty: 50 });
    expect(formatUnitPrice({ value: 260, unit: "un", qty: 50 })).toBe("$260 c/u");
  });
  it("sin medida o ambigua", () => {
    expect(unitPriceFromTitle("Notebook Lenovo IdeaPad 512 GB", 399990)).toBeUndefined();
    expect(unitPriceFromTitle("Consola PS5", 499990)).toBeUndefined();
    expect(unitPriceFromTitle("Celular 5G 128 GB", 199990)).toBeUndefined();
  });
  it("lo que rinde no es lo que trae", () => {
    expect(unitPriceFromTitle("Detergente Para Diluir Omo Concentrado 500ml Rinde 3lts", 6990)).toMatchObject({ qty: 500, value: 13980 });
    expect(unitPriceFromTitle("Detergente Liquido Para Diluir Omo 500ml Rinde 3lts Pack X4", 18690)).toMatchObject({ qty: 2000, value: 9345 });
    expect(unitPriceFromTitle("Detergente Para Diluir Omo Concentrado Rinde 3lts", 6990)).toBeUndefined();
    expect(unitPriceFromTitle("Omo Diluible 500 ml Rinde 3 L + Quix Ultra 500 ml", 14990)).toBeUndefined();
  });
  it("la capacidad de un aparato no es contenido", () => {
    for (const t of ["Cafetera Oster 1.1 L BVSTDCS51B", "Lavadora Samsung 10 kg", "Hervidor eléctrico 1,7 L", "Freidora de aire Philips 4.1 L", "Sartén 1 kg", "Termo Stanley 1 L"])
      expect(unitPriceFromTitle(t, 49990), t).toBeUndefined();
  });
  it("lo que se gasta en un aparato sí", () => {
    for (const t of ["Detergente lavadora 3 L", "Lavavajillas líquido 750 ml", "Descalcificador cafetera 500 ml", "Café molido para cafetera 250 g", "Leche en polvo 1 kg"])
      expect(unitPriceFromTitle(t, 4990), t).toBeDefined();
  });
  it("formato", () => {
    expect(formatUnitPrice({ value: 2997, unit: "L", qty: 3000 })).toBe("$2.997/L");
  });
});
