import { describe, expect, it } from "vitest";
import { cleanBenefit } from "./hunt-summary";
import { normalizeListingUrl, storeHref } from "./url";

describe("storeHref", () => {
  it("devuelve el www. que la tienda necesita para abrir la ficha", () => {
    const url = "https://www.falabella.com/falabella-cl/product/155599873/licuadora";
    expect(storeHref(normalizeListingUrl(url))).toBe(url);
    expect(storeHref(url)).toBe(url);
  });
  it("no toca subdominios ni otras tiendas", () => {
    for (const u of ["https://simple.ripley.cl/MPM10003434716", "https://articulo.mercadolibre.cl/MLC-1", "https://tiendita.cl/p/1?a=falabella.com"]) expect(storeHref(u)).toBe(u);
  });
});

it("beneficio sin el paréntesis suelto del final", () => {
  expect(cleanBenefit("(20% off pagando con CMR)")).toBe("20% off pagando con CMR");
  expect(cleanBenefit("20% off (tope $10.000)")).toBe("20% off (tope $10.000)");
});
