import { describe, expect, it } from "vitest";
import { groupResults, matchesQuery, parseQuery, sameProduct } from "./search";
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
  it("para mujer no salen las de joven, niño ni bebé; al buscarlas sí", () => {
    const names = ["Zapatillas Urbanas Puma Mujer Carina 3.0 Blancas", "Zapatillas Urbanas Puma Joven Carina 3.0 Blancas", "Zapatillas Urbanas Puma Bebé Carina 3.0 Blancas", "Zapatillas Urbanas Puma Niño Carina 3.0 Blancas"];
    const found = (q: string) => names.filter((n) => matchesQuery(parseQuery(q), n)).map((n) => n.split(" ")[3]);
    expect(found("zapatillas puma carina mujer")).toEqual(["Mujer"]);
    expect(found("zapatillas puma carina joven")).toEqual(["Joven"]);
    expect(found("zapatillas puma carina juvenil")).toEqual(["Joven"]);
    expect(found("zapatillas puma carina bebé")).toEqual(["Bebé"]);
    expect(found("zapatillas puma carina bebé niña")).toEqual(["Bebé"]);
    expect(found("zapatillas puma carina niña")).toEqual(["Joven", "Niño"]);
    expect(found("zapatillas puma carina")).toHaveLength(4);
    // Lo que no dice para quién es se sigue mostrando, y lo unisex también.
    for (const n of ["Zapatillas Puma Carina 3.0", "Zapatillas Puma Carina Unisex"]) expect(matchesQuery(parseQuery("puma carina mujer"), n), n).toBe(true);
    // "bebé" se exige: un shampoo cualquiera no sirve.
    expect(matchesQuery(parseQuery("shampoo bebe"), "Shampoo Pantene 400 ml")).toBe(false);
  });
  it("no junta en una tarjeta la de mujer con la de joven", () => {
    const it = (storeId: string, title: string) => ({ storeId, title, url: `https://${storeId}.cl/x`, priceNormal: 40000, stockStatus: "in_stock" as const });
    const same = (a: string, b: string) => sameProduct(it("a", a), it("b", b));
    expect(same("Zapatillas Urbanas Puma Mujer Carina 3.0 Blancas", "Zapatillas Urbanas Puma Joven Carina 3.0 Blancas")).toBe(false);
    expect(same("Zapatillas Urbanas Puma Mujer Carina 3.0 Blancas", "Zapatillas Puma Carina 3.0 Blancas")).toBe(true);
    expect(same("Zapatillas Urbanas Puma Joven Carina 3.0 Blancas", "Zapatillas Urbanas Puma Niña Carina 3.0 Blancas")).toBe(true);
  });
  it("aparece al buscar", () => {
    const r = readTile(s, { href, alt: "Zapatillas Urbanas Vans Hombre Brooklyn Negro", text: "$64.990" })!;
    expect(groupResults([r], parseQuery("vans brooklyn hombre"))).toHaveLength(1);
    expect(groupResults([r], parseQuery("vans brooklyn mujer"))).toHaveLength(0);
  });
});
