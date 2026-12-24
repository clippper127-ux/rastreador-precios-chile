import { describe, expect, it } from "vitest";
import { parseQuery } from "../search";
import { mentionWords, sameOffer, seenVerdict } from "./seen";

const same = (a: string, b: string, brand?: string) => sameOffer({ title: a }, { title: b, brand });

describe("mismo producto entre un canal y una tienda", () => {
  it.each([
    ["Apple iPhone 15 128GB Negro", "Apple iPhone 15 (128 GB) - Azul - Distribuidor Autorizado"],
    ["Audífonos Sony WH-CH720N", "Audífonos Inalámbricos Con Noise Cancelling Wh-ch720n Color Blanco"],
    ['Smart TV Samsung 55" UN55DU7000', "Televisor Samsung 55 pulgadas Crystal UHD UN55DU7000"],
    ["Detergente Ariel líquido 3 L", "Detergente Líquido Ariel 3 lt"],
  ])("«%s» = «%s»", (a, b) => expect(same(a, b)).toBe(true));
  it.each([
    ["Apple iPhone 15 128GB", "Apple iPhone 15 256GB"],
    ["Apple iPhone 15 128GB", "Apple iPhone 15 Pro 128GB"],
    ["Apple iPhone 15 128GB", "Apple iPhone 15 128GB Reacondicionado"],
    ["Freidora de aire Oster 5 L", "Freidora de aire Oster 8 L"],
    ["Freidora de aire Oster 5 L", "Papel para Freidora de aire Oster 5 L"],
    ["Detergente Ariel 3 L", "Detergente Omo 3 L"],
    ["Zapatillas Nike", "Zapatillas Nike Revolution 7"],
    ["Polera Oversize", "Polera Oversize"],
    ["Perfume Mujer Cloud Ariana Grande 100 ml EDP", "Perfume Mujer Cloud Pink Ariana Grande 100 ml EDP"],
    ["Smart TV LG 50 pulgadas NANO85", "Smart TV LG 65 pulgadas NANO85"],
  ])("«%s» ≠ «%s»", (a, b) => expect(same(a, b)).toBe(false));
  it("la marca puede venir aparte", () => expect(same("Freidora Oster 5 L acero", "Freidora 5 L acero", "Oster")).toBe(true));
});

it("palabras para buscar en la base", () => {
  expect(mentionWords(parseQuery("Audífonos Sony WH-CH720N"))).toEqual(["audifono", "ch720n", "sony"]);
  expect(mentionWords(parseQuery("tv 55"))).toEqual(["55"]);
});

it("veredicto", () => {
  const h = { min: 30000, minAt: new Date("2026-12-10T12:00:00Z"), days: 2 };
  expect(seenVerdict(40000, h)).toEqual({ tone: "caution", text: "En tus canales estuvo a $30.000 el 10/12 (25% menos)" });
  expect(seenVerdict(30100, h)?.text).toContain("Igual a su mejor precio");
  expect(seenVerdict(25000, h)?.tone).toBe("deal");
  expect(seenVerdict(80000, h)).toBeUndefined();
  expect(seenVerdict(80000, { ...h, days: 5 })?.tone).toBe("caution");
  expect(seenVerdict(15000, h)).toBeUndefined();
  expect(seenVerdict(undefined, h)).toBeUndefined();
});
