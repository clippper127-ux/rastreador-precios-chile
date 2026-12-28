import { describe, expect, it } from "vitest";
import { groupResults, parseQuery } from "./search";
import { CATALOG_STORES, readTile } from "./store-catalog";

const s = CATALOG_STORES.find((x) => x.id === "belsport")!;
const href = "https://www.belsport.cl/Categories/Genero/Hombre/Zapatillas-Hombre/Zapatillas-Urbanas-Vans-Hombre-Brooklyn-Negro/p/VN000D7QBA2420";

describe("catálogo de Belsport", () => {
  it("precio normal y de oferta de la tarjeta", () => {
    expect(readTile(s, { href, alt: "Zapatillas Urbanas Vans Hombre Brooklyn Negro", image: "https://api-prd.ynk.cl/medias/x.webp", text: "Retiro en 3 horas\nLlega mañana RM\n\nZapatillas Urbanas Vans Hombre Brooklyn Negro\n\n$64.990\n$48.990\n-25%\n\nCOMPRAR" })).toMatchObject({
      storeId: "belsport",
      title: "Zapatillas Urbanas Vans Hombre Brooklyn Negro",
      sku: "VN000D7QBA2420",
      priceNormal: 64990,
      priceOffer: 48990,
      stockStatus: "in_stock",
    });
  });
  it("sin foto usa el nombre escrito, y sin oferta queda solo el normal", () => {
    const r = readTile(s, { href, text: "Retiro RM\nZapatillas Vans Brooklyn\n$59.990\nCOMPRAR" });
    expect(r).toMatchObject({ title: "Zapatillas Vans Brooklyn", priceNormal: 59990 });
    expect(r?.priceOffer).toBeUndefined();
  });
  it("no confunde textos con precios ni categorías con productos", () => {
    expect(readTile(s, { href, alt: "Zapatillas Vans", text: "Despacho gratis desde $49.990\nCOMPRAR" })).toBeUndefined();
    expect(readTile(s, { href: "https://www.belsport.cl/Mujer/c/black-mujer", alt: "Mujer", text: "$9.990" })).toBeUndefined();
  });
  it("aparece al buscar", () => {
    const r = readTile(s, { href, alt: "Zapatillas Urbanas Vans Hombre Brooklyn Negro", text: "$64.990" })!;
    expect(groupResults([r], parseQuery("vans brooklyn hombre"))).toHaveLength(1);
    expect(groupResults([r], parseQuery("vans brooklyn mujer"))).toHaveLength(0);
  });
});
