import { describe, expect, it } from "vitest";
import { binMatches, extractBins } from "./bins";

describe("extractBins", () => {
  it("toma los BIN de un descuento bancario", () => {
    const r = extractBins("🔥 Paris: 30% dcto con tarjetas Santander que empiecen con 4567 89 o 523456XX\nTope $20.000");
    expect(r.map((b) => b.bin)).toEqual(["456789", "523456"]);
    expect(r[0]!.bank).toBe("Santander");
    expect(r[0]!.benefit).toContain("30% dcto");
    expect(r[0]!.benefit).not.toContain("4567");
  });

  it("acepta 'BIN:' y 'primeros 6 dígitos'", () => {
    expect(extractBins("Promo Ripley BIN: 549123 aplica 6 cuotas sin interés").map((b) => b.bin)).toEqual(["549123"]);
    expect(extractBins("Descuento Tenpo, primeros 6 dígitos 4093-11").map((b) => b.bin)).toEqual(["409311"]);
  });

  it("nunca toma un número de tarjeta completo", () => {
    expect(extractBins("descuento con tarjeta que empiece con 4567 8912 3456 7890")).toEqual([]);
    expect(extractBins("BIN descuento 4567891234567890")).toEqual([]);
  });

  it("ignora mensajes de fraude con tarjetas", () => {
    expect(extractBins("BIN 456789 para gen, lives con cvv")).toEqual([]);
  });

  it("no confunde precios ni mensajes sin contexto", () => {
    expect(extractBins("Notebook a $459.990, descuento 20%")).toEqual([]);
    expect(extractBins("Pedido 456789 llegó")).toEqual([]);
  });

  it("compara con lo que escribe la persona", () => {
    expect(binMatches("456789", "4567 8912")).toBe(true);
    expect(binMatches("456789", "4568")).toBe(false);
    expect(binMatches("456789", "45")).toBe(false);
  });
});
