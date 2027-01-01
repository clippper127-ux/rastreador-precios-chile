import { describe, expect, it } from "vitest";
import { captureFrom, pickGoogle, productCode, sameListing } from "./google-prices";

describe("precio de lo seguido por Google Shopping", () => {
  it("reconoce la misma ficha aunque cambie el nombre en el link", () => {
    expect(productCode("https://paris.cl/MK9ZIB0DCL.html")).toBe("MK9ZIB0DCL");
    expect(productCode("https://paris.cl/licuadora-somela-500-w-MK9ZIB0DCL.html")).toBe("MK9ZIB0DCL");
    expect(productCode("https://simple.ripley.cl/licuadora-500-w-mpm10003434716")).toBe("MPM10003434716");
    expect(productCode("https://falabella.com/falabella-cl/product/155599873/licuadora/155599874")).toBe("155599873");
    expect(productCode("https://paris.cl/licuadora-blanca.html")).toBeUndefined();
    expect(productCode("https://paris.cl/shampoo-1000ml.html")).toBeUndefined();
  });
  it("solo toma la misma tienda y el mismo código", () => {
    const offers = [
      { store: "Sodimac", title: "x", url: "https://sodimac.cl/sodimac-cl/articulo/155599873/licuadora/155599874", price: 1 },
      { store: "Lider", title: "x", url: "https://lider.cl/ip/Licuadora-Blanco/00780467506112", price: 27990 },
    ];
    expect(sameListing(offers, { storeId: "lider", url: "https://lider.cl/ip/ip/cocina/licuadora/00780467506112" })?.price).toBe(27990);
    expect(sameListing(offers, { storeId: "lider", url: "https://lider.cl/ip/ip/cocina/licuadora/00780467506999" })).toBeUndefined();
    expect(sameListing(offers, { storeId: "falabella", url: "https://falabella.com/falabella-cl/product/155599873/licuadora" })).toBeUndefined();
  });
  const known = { url: "https://paris.cl/MK9ZIB0DCL.html", title: "Licuadora", priceNormal: 34990, priceOffer: 27990, priceCard: 25990, cardName: "Cencosud" };
  it("mismo precio: conserva el normal y el de tarjeta", () => expect(captureFrom(known, 27990)).toMatchObject({ priceNormal: 34990, priceOffer: 27990, priceCard: 25990 }));
  it("bajó: guarda el nuevo sin inventar el de tarjeta", () => {
    expect(captureFrom(known, 24990)).toMatchObject({ priceNormal: 34990, priceOffer: 24990 });
    expect(captureFrom(known, 24990)?.priceCard).toBeUndefined();
    expect(captureFrom(known, 36990)).toMatchObject({ priceNormal: 36990 });
  });
  it("un salto enorme no se cree", () => expect(captureFrom(known, 9990)).toBeUndefined());
  it("elige la ficha del mismo modelo", () => {
    const r = (title: string) => ({ storeId: "google:X", url: "https://g", title, priceNormal: 1, stockStatus: "unknown" as const, googleToken: title });
    const list = [r("Licuadora Somela BL1500 Negro 1,75 Lts"), r("Licuadora Personal Somela PB260 Nutriexpert Blanco 0,6 Lts – 500 W")];
    expect(pickGoogle(list, "Licuadora Somela Pb260 Nutriexpert / 0.6 Litros / 500 Watts")?.title).toContain("PB260");
    expect(pickGoogle(list.slice(0, 1), "Licuadora Somela Pb260 Nutriexpert / 0.6 Litros / 500 Watts")).toBeUndefined();
  });
});
