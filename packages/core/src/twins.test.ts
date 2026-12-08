import { describe, expect, it } from "vitest";
import { duplicatePairs, findTwin, rankJoinCandidates, sameOwnedProduct, type OwnedProduct } from "./twins";

const p = (productId: string, links: [string, string, string][], brand?: string): OwnedProduct => ({
  productId,
  brand,
  links: links.map(([storeId, url, title]) => ({ storeId, url, title })),
});

// Links reales de la lista (2026-12-01).
const vans = p(
  "vans",
  [
    ["vans", "https://vans.cl/products/zapatilla-unisex-brooklyn-ls-vans-vn000d7qba2-n12", "Zapatilla Hombre Brooklyn Negro Vans"],
    ["mercadolibre", "https://mercadolibre.cl/zapatilla-hombre-brooklyn-ls-negroblanco-vans/up/MLCU3583816543", "Zapatilla Hombre Brooklyn Ls Negro/blanco Vans"],
  ],
  "Vans",
);
const zapatos = p("zapatos", [["zapatos", "https://zapatos.cl/zapatilla-unisex-brooklyn-ls-vans-vn000d7qba2-n12/p", "Zapatilla Adulto Brooklyn Negro Vans"]], "Vans");
const belsport = p(
  "belsport",
  [
    [
      "belsport",
      "https://belsport.cl/Categories/Genero/Hombre/Zapatillas-Hombre/Zapatillas-Urbanas-Hombre/Zapatillas-Urbanas-Vans-Hombre-Brooklyn-Negro/p/VN000D7QBA2420",
      "Zapatillas Urbanas Vans Hombre Brooklyn Negro",
    ],
  ],
  "Vans",
);
const ps5Paris = p(
  "ps5-paris",
  [["paris", "https://paris.cl/consola-ps5-slim-digital-825gb-con-astro-bot-y-gran-turismo-7-316547999.html", "PlayStation Consola PS5 Slim Digital 825GB con Astro Bot y Gran Turismo 7"]],
  "PlayStation",
);
const ps5Ml = p(
  "ps5-ml",
  [["mercadolibre", "https://mercadolibre.cl/consola-playstation-5-digital-slim-juego-astro-bot-y-gran-turismo-7/p/MLC61403702", "Consola Playstation 5 Digital Slim + Juego Astro Bot y Gran Turismo 7"]],
  "PlayStation",
);

describe("productos repetidos en la lista", () => {
  it("mismo código de modelo en varias tiendas (talla al final incluida)", () => {
    expect(sameOwnedProduct(vans, zapatos)).toBe(true);
    expect(sameOwnedProduct(vans, belsport)).toBe(true);
    expect(sameOwnedProduct(zapatos, belsport)).toBe(true);
  });

  it("mismo pack de consola con títulos distintos", () => {
    expect(sameOwnedProduct(ps5Paris, ps5Ml)).toBe(true);
  });

  it("no junta productos distintos ni dos links de la misma tienda", () => {
    expect(sameOwnedProduct(vans, ps5Paris)).toBe(false);
    // ps5Ml es de Mercado Libre y vans ya tiene Mercado Libre.
    expect(sameOwnedProduct(vans, p("x", [["mercadolibre", "https://mercadolibre.cl/a/p/MLC1", "Zapatilla Hombre Brooklyn Ls Negro/blanco Vans"]], "Vans"))).toBe(false);
    const tb = p("tb", [["paris", "https://paris.cl/consola-ps5-slim-1tb-1.html", "Consola PS5 Slim 1TB"]]);
    const gb = p("gb", [["falabella", "https://falabella.com/falabella-cl/product/1/x/2", "Consola PS5 Slim 825GB"]]);
    expect(sameOwnedProduct(tb, gb)).toBe(false);
  });

  it("EAN distinto manda", () => {
    expect(sameOwnedProduct({ ...zapatos, ean: "7801234567890" }, { ...belsport, ean: "7801234567891" })).toBe(false);
  });

  it("para unir a mano: el mismo modelo primero, después lo parecido", () => {
    const otra = p("otra", [["paris", "https://paris.cl/zapatilla-vans-old-skool-1.html", "Zapatilla Vans Old Skool Negro"]], "Vans");
    const r = rankJoinCandidates(zapatos, [ps5Paris, otra, belsport]);
    expect(r.map((x) => x.productId)).toEqual(["belsport", "otra", "ps5-paris"]);
    expect(r[0]!.score).toBe(1);
    expect(r.find((x) => x.productId === "ps5-paris")!.score).toBeLessThan(0.1);
  });

  it("pares: queda el que tiene más tiendas", () => {
    const pairs = duplicatePairs([zapatos, belsport, vans, ps5Paris, ps5Ml]);
    expect(pairs).toContainEqual(["vans", "zapatos"]);
    expect(pairs.some(([a, b]) => [a, b].sort().join() === "ps5-ml,ps5-paris")).toBe(true);
    expect(findTwin(belsport, [vans, ps5Paris])).toBe("vans");
  });
});
