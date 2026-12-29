import { describe, expect, it } from "vitest";
import { groupResults, sameProduct } from "./search";

const it_ = (storeId: string, title: string, brand?: string) => ({ storeId, title, brand, url: `https://${storeId}.cl/x`, priceNormal: 50000, stockStatus: "in_stock" as const });
const same = (a: string, b: string, brand = "Nike") => sameProduct(it_("belsport", a), it_("otra", b, brand));

describe("ropa y calzado: mismo modelo o nada (títulos reales, 2026-12-28)", () => {
  it.each([
    ["Zapatillas Training Nike Mujer Air Max Nuaxis Negras/Blancas", "Zapatilla Nike Air Max Nuaxis Mujer Negro", "Nike"],
    ["Zapatillas Running Nike Mujer Downshifter 14 Negras", "Downshifter 14 Zapatilla Running Mujer Negro", "NIKE"],
    ["Zapatillas Running Nike Mujer Defy Blancas", "Zapatilla Running Nike Run Defy Mujer Blanco", "Nike"],
    ["Zapatillas Urbanas Puma Hombre Caven III Negras", "Zapatilla Escolar Hombre Puma Caven Iii Negro", "Puma"],
    ["Zapatillas Urbanas adidas Mujer VL Court 3.0 Grises", "Zapatilla Adidas Vl Court 3 Mujer Gris", "Adidas"],
    ["Zapatillas Urbanas Nike Mujer Court Vision Low Beiges", "Zapatillas Court Vision Low Crema Mujer", "NIKE"],
  ])("«%s» es «%s»", (a, b, brand) => expect(same(a, b, brand)).toBe(true));
  it.each([
    ["Zapatillas Training Nike Mujer Air Max Nuaxis Negras/Blancas", "Air Max Plus Zapatillas Nike Mujer Negro", "Nike"],
    ["Zapatillas Urbanas Nike Mujer Air Max Invigor Blancas/Rojas", "Air Force 1 Zapatilla Urbana Mujer Blanco", "NIKE"],
    ["Zapatillas Running adidas Mujer Galaxy 8 Moradas", "Zapatilla Running Adidas Galaxy 7 Mujer Morado", "Adidas"],
    ["Zapatillas Urbanas adidas Mujer VL Court 3.0 Negras", "Zapatilla Adidas Vl Court Bold Mujer Negro", "Adidas"],
    ["Zapatilla Urbanas Nike Mujer Court Vision Low Blancas", "Court Vision Alta Zapatilla Urbana Mujer Blanco", "NIKE"],
    ["Zapatilla Urbanas Puma Hombre Caven III Negras/Blancas", "Zapatilla Puma Urbana Hombre Negro", "Puma"],
    ["Zapatilla Running Nike Mujer Revolution 8 Rosadas", "Zapatilla Running Nike Revolution 8 Mujer Negro", "Nike"],
    ["Camiseta Nike Essential Negro", "Polera Negro Hombre", "NIKE"],
    ["Polera Nike Club Negra", "Polerón Nike Club Negro", "Nike"],
  ])("«%s» no es «%s»", (a, b, brand) => expect(same(a, b, brand)).toBe(false));
  it("una tienda que no dice el color no une la negra con la blanca", () => {
    const g = groupResults([it_("a", "Zapatillas Nike Mujer Revolution 8 Negras", "Nike"), it_("b", "Zapatilla Revolution 8 Mujer", "Nike"), it_("c", "Zapatilla Nike Revolution 8 Mujer Blanco", "Nike")]);
    expect(g.map((x) => x.items.length)).toEqual([2, 1]);
  });
  it("el código del fabricante manda sobre el título", () => {
    const code = (id: string, title: string) => ({ ...it_(id, title), url: `https://${id}.cl/p/VN000D7QBA2` });
    expect(sameProduct(code("vans", "Zapatilla Brooklyn LS"), code("zapatos", "Zapatilla Adulto Brooklyn Negro Vans"))).toBe(true);
  });
});
