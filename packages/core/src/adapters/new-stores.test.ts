import { describe, expect, it } from "vitest";
import { parseJsonLdProduct } from "../structured";
import { parseListingUrl } from "./index";

describe("Zapatos.cl y Belsport", () => {
  it("zapatos.cl: ficha de servidor", () => {
    expect(parseListingUrl("https://www.zapatos.cl/zapatilla-unisex-brooklyn-ls-vans-vn000d7qba2-n12/p")).toMatchObject({
      ok: true,
      storeId: "zapatos",
      mode: "server",
    });
  });

  it("belsport: ficha por extensión, sin el tracking de Google", () => {
    const r = parseListingUrl(
      "https://www.belsport.cl/Categories/Genero/Hombre/Zapatillas-Hombre/Zapatillas-Urbanas-Hombre/Zapatillas-Urbanas-Vans-Hombre-Brooklyn-Negro/p/VN000D7QBA2420?utm_source=google&utm_medium=cpc&gclid=abc&gbraid=x",
    );
    expect(r).toEqual({
      ok: true,
      url: "https://belsport.cl/Categories/Genero/Hombre/Zapatillas-Hombre/Zapatillas-Urbanas-Hombre/Zapatillas-Urbanas-Vans-Hombre-Brooklyn-Negro/p/VN000D7QBA2420",
      storeId: "belsport",
      storeName: "Belsport",
      mode: "extension",
    });
    expect(parseListingUrl("https://www.belsport.cl/Categories/Genero/Hombre/c/belsHombre")).toMatchObject({ ok: false, reason: "not_product" });
  });

  it("JSON-LD con una oferta por talla: hay stock si alguna talla tiene; el código interno no es EAN", () => {
    const ld = parseJsonLdProduct({
      "@type": "Product",
      name: "Zapatilla Adulto Brooklyn Negro Vans",
      gtin: "05237016",
      offers: {
        "@type": "AggregateOffer",
        offers: [
          { "@type": "Offer", price: 59990, availability: "http://schema.org/OutOfStock" },
          { "@type": "Offer", price: 59990, availability: "http://schema.org/InStock" },
        ],
      },
    });
    expect(ld.stockStatus).toBe("in_stock");
    expect(ld.ean).toBeUndefined();
  });
});
