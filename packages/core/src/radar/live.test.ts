import { describe, expect, it } from "vitest";
import { liveState, pickSameProduct, sameProductName } from "./live";

// Nombres reales: ofertas enviadas (dic 2026) contra lo que devolvió el buscador de la tienda.
describe("mismo producto por nombre", () => {
  it("mismo producto aunque cambie el orden, la marca o los signos", () => {
    expect(sameProductName("IMPORTCLICK Trípode 3 Segmentos Cámaras Celular Smartphone", "Trípode 3 Segmentos Cámaras Celular Smartphone", "IMPORTCLICK")).toBe(true);
    expect(sameProductName("Generico Removedor De Masa Para Robot Thermomix Tm6 Tm5 Tm31 Osojimix", "Removedor De Masa Para Robot Thermomix®tm6 Tm5 Tm31 Osojimix")).toBe(true);
    expect(sameProductName("Star Wars Mini Mochila Pro Grogu", "Mini Mochila Pro Star Wars Grogu")).toBe(true);
  });

  it("otra medida u otra cantidad es otro producto", () => {
    expect(sameProductName("Doral Tetera 5 L Acero Inoxidable", "Tetera Atlanta Acero Inoxidable 3 Lts color ROJO", "Doral")).toBe(false);
    expect(sameProductName("Casaideal Esferas De Navidad Doradas / 36 Piezas", "Esferas De Navidad Casaideal Doradas / 4 Piezas")).toBe(false);
    expect(sameProductName("Generico Espátula Plástica Raspar Crema Mantequilla Pastel Masa", "3 Espátulas Plásticas, Raspar Crema, Mantequilla")).toBe(false);
  });

  it("parecido no basta", () => {
    expect(sameProductName("Nars Gloos Afterglow Lip Get Happy", "Labial Afterglow Lip Shine", "Nars")).toBe(false);
    expect(sameProductName("Sensi Dacqua Sidney Acero Inoxidable Niquel", "Toallero Sidney niquel", "Sensi Dacqua")).toBe(false);
    expect(sameProductName("Casaideal Individuales Navideños Dorado", "Individuales Navideños Rojo Plateado Dorado Casaideal")).toBe(false);
    expect(sameProductName("Taza Roja", "Taza Roja")).toBe(false); // muy corto para estar seguros
  });
});

describe("precio de ahora", () => {
  const r = (title: string, price: number) => ({ title, price });
  it("entre varios vendedores toma el precio más parecido y descarta los absurdos", () => {
    const t = "Trípode 3 Segmentos Cámaras Celular";
    expect(pickSameProduct({ title: t, price: 7990 }, [r(t, 12990), r(t, 8490), r(t, 990), r(t, 99990)], (x) => x.price)?.price).toBe(8490);
    expect(pickSameProduct({ title: t, price: 7990 }, [r("Trípode 4 Segmentos Cámaras Celular", 7990)], (x) => x.price)).toBeUndefined();
  });
  it("sigue o subió", () => {
    expect(liveState(7990, 7990)).toBe("in");
    expect(liveState(7990, 6990)).toBe("in");
    expect(liveState(7990, 8100)).toBe("in");
    expect(liveState(7990, 15990)).toBe("up");
    expect(liveState(undefined, 15990)).toBe("in");
  });
});
