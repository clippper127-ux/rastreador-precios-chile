import { describe, expect, it } from "vitest";
import { binMatches, binSearch, cardCategory, cardNetwork, extractBins, findBins, parseBin } from "./bins";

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

describe("findBins: BIN en una conversación de grupo", () => {
  it("la respuesta trae solo el número y la pregunta el banco y la tienda", () => {
    expect(findBins("456789 30%", ["Hola, alguien tiene cupon bci para varsovienne?"])).toEqual([
      { bin: "456789", bank: "BCI", store: "Varsovienne", benefit: "30%" },
    ]);
    expect(findBins("456789 ❤️", ["quien tiene los 6 primeros digitos de su tarjeta itau black credito 🙏"])[0]).toMatchObject({ bin: "456789", bank: "Itaú", type: "credito", tier: "black" });
    expect(findBins("523456 cmr")[0]).toMatchObject({ bin: "523456", bank: "Banco Falabella / CMR" });
  });
  it("la pregunta da el banco, pero no se guarda como si fuera el descuento", () => {
    expect(findBins("456789 ❤️", ["Alguien comparte sus 6 número s de bci para descuento :("])).toEqual([{ bin: "456789", bank: "BCI" }]);
    expect(findBins("456789", ["alguien tiene los digitos bci del 30% para descuento?"])[0]!.benefit).toContain("30%");
  });
  it("«solo con los dígitos funciona 456789»", () => {
    const r = findBins("No es un cupon, solo con los digitos funciona 456789🤗", ["gracias!!", "alguien tiene un cupon para varsovienne?"]);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ bin: "456789", store: "Varsovienne" });
  });
  it("tienda desconocida al final de la pregunta", () => {
    expect(findBins("456789", ["alguien tiene los digitos de santander para bombonella?"])[0]).toMatchObject({ store: "Bombonella" });
    expect(findBins("456789", ["alguien tiene los digitos de santander para comprar?"])[0]!.store).toBeUndefined();
  });
  it("no confunde precios, pedidos, códigos ni números sueltos", () => {
    const ask = ["alguien tiene cupon bci?"];
    expect(findBins("299990", ask)).toEqual([]);
    expect(findBins("me salió 459.990", ask)).toEqual([]);
    expect(findBins("mi pedido 456789 no llega", ask)).toEqual([]);
    expect(findBins("código de verificación 456789", ask)).toEqual([]);
    expect(findBins("456789", ["buenos días", "qué calor"])).toEqual([]);
    expect(findBins("456789")).toEqual([]);
  });
  it("nunca una tarjeta completa ni fraude", () => {
    const ask = ["los 6 primeros digitos de su tarjeta?"];
    expect(findBins("4567 8912 3456 7890", ask)).toEqual([]);
    expect(findBins("4567891234567890", ask)).toEqual([]);
    expect(findBins("456789 123 cvv", ask)).toEqual([]);
    expect(findBins("456789", ["busco bin con cvv para generar tarjetas"])).toEqual([]);
  });
  it("categoría", () => {
    expect(cardCategory("Santander débito")).toEqual({ type: "debito" });
    expect(cardCategory("crédito y débito")).toEqual({});
    expect(cardCategory("oferta Black Friday")).toEqual({});
    expect(cardCategory("CMR Visa Elite")).toEqual({ tier: "elite" });
    expect(cardCategory("Itaú Legend")).toEqual({ tier: "legend" });
    expect(cardCategory("la wordmember límited")).toEqual({ tier: "worldmember" });
    const cmr = { bank: "Banco Falabella / CMR", bin: "465375", type: "credito", tier: "elite" } as const;
    expect(["cmr", "falabella", "cmr elite", "Crédito visa"].every((q) => binSearch(cmr, q))).toBe(true);
    expect(["bci", "cmr gold", "bci credito"].some((q) => binSearch(cmr, q))).toBe(false);
    expect(binSearch({ bank: "BancoEstado", bin: "434559", type: "debito", tier: null }, "cuenta rut")).toBe(true);
    expect(cardCategory("Visa Signature crédito")).toEqual({ type: "credito", tier: "signature" });
  });
});

it("el código de un producto no es un BIN aunque antes se hablara de tarjetas", () => {
  const asked = ["alguien tiene los digitos de una visa de credito?"];
  expect(findBins("📷 Leído de la imagen:\nZapatilla Puma Mujer 397462 19\nTienda: Mercado Libre\n$64.990 -> $26.990 (58%)", asked)).toEqual([]);
  expect(findBins("Zapatilla Puma 397462 $64.990 → $26.990", asked)).toEqual([]);
  expect(findBins("397462", asked)).toHaveLength(1);
});

it("BIN a mano: solo 6 dígitos exactos", () => {
  expect(parseBin("4567 89")).toBe("456789");
  expect(parseBin("4567 8912 3456 7890")).toBeUndefined();
  expect(parseBin("45678")).toBeUndefined();
  expect(parseBin("856789")).toBeUndefined();
  expect([cardNetwork("456789"), cardNetwork("523456"), cardNetwork("371234")]).toEqual(["Visa", "Mastercard", "American Express"]);
});
