import { describe, expect, it } from "vitest";
import { binVerdict } from "./bins";
import { cleanRequest, matchesRequest, parseRequest } from "./requests";

describe("pedidos en lenguaje normal", () => {
  it.each([
    ["avísame si sale una freidora bajo $40.000", { query: "freidora", maxPrice: 40000 }],
    ["Avisame cuando haya ofertas de zapatillas vans por menos de 30 lucas", { query: "zapatillas vans", maxPrice: 30000 }],
    ["busco ps5 slim hasta 400 mil", { query: "ps5 slim", maxPrice: 400000 }],
    ["hola, quiero un notebook gamer máximo 1,2 millones", { query: "notebook gamer", maxPrice: 1200000 }],
    ["necesito pañales pampers talla G", { query: "pañales pampers talla G" }],
    ["avísame si baja la airfryer philips", { query: "airfryer philips" }],
    ["avísame de poleras negras a menos de 10k porfa", { query: "poleras negras", maxPrice: 10000 }],
  ])("«%s»", (t, want) => expect(parseRequest(t)).toEqual(want));
  it.each(["avísame bajo 25.000", "paris", "quiero un cupon de paris", "busco https://x.cl/a", "avísame si sale una tele bajo 3", "quiero 4567 8912 3456 7890"])("no es un pedido: «%s»", (t) =>
    expect(parseRequest(t)).toBeUndefined(),
  );
  it("cumple solo con el producto y el precio", () => {
    const r = { query: "freidora", maxPrice: 40000 };
    expect(matchesRequest(r, { title: "Freidora de Aire Oster 5 L", price: 39990 })).toBe(true);
    expect(matchesRequest(r, { title: "Freidora de Aire Oster 5 L", price: 49990 })).toBe(false);
    expect(matchesRequest(r, { title: "Freidora de Aire Oster 5 L" })).toBe(false);
    expect(matchesRequest(r, { title: "Papel para freidora de aire", price: 3990 })).toBe(false);
    expect(matchesRequest({ query: "freidora" }, { title: "Freidora Philips" })).toBe(true);
    expect(cleanRequest("123456")).toBeUndefined();
  });
});

describe("¿funcionó el BIN?", () => {
  it.each([
    ["me sirvió!! gracias", true], ["Si funciona", true], ["a mi me paso bien", true],
    ["no me funcionó", false], ["dice inválido", false], ["ya no sirve", false],
    ["¿funcionó?", undefined], ["te paso el dato", undefined], ["gracias", undefined], ["me paso el link?", undefined],
  ])("«%s» → %s", (t, want) => expect(binVerdict(t)).toBe(want));
});
