import { describe, expect, it } from "vitest";
import { dealCategories as cats, containsAnyWord, parseBlockRequest, parseBlockWords } from "./categories";

describe("autos y libros (avisos reales 07-08/12)", () => {
  it("repuestos de auto", () => {
    for (const t of [
      "Mercado Libre Global Energy Sensor Oxigeno Para Kia Morning 1.2 2011-2017 ( Posición 1)",
      "Mercado Libre Bisel Inf Der Parachoque Tras Gac Emzoom Gs/Gb Original",
      "Mercado Libre Filtro De Combustible Gac Gs3 1.5 Gs4 1.3t Ga4 1.5 Original",
      "Mercado Libre Mhl Vernet Sensor Bulbo Temperatura Citroen C3 Ep6 1.6 2014-2022",
    ])
      expect(cats(t), t).toContain("autos");
  });
  it("libros y cómics", () => {
    for (const t of ["🐰#Panini ✨💰 Dscto. 98% Ataque De Los Titanes N.26", "Falabella ⚠️ Zig Zag El Increíble Mundo De Llanca", "Falabella ⚠️ Anaya Días Sin Final"])
      expect(cats(t), t).toContain("libros");
  });
  it("no confunde ropa, repuestos de electro ni juguetes", () => {
    expect(cats("Polera Manga Corta Niño Mickey")).not.toContain("libros");
    expect(cats("Cortador Para Licuadora Thomas Th-501v Repuesto 6 Aspas")).not.toContain("autos");
    expect(cats("Vehículo de juguete a control remoto EshopAngie")).not.toContain("autos");
  });
  it("no confunde: silla de auto, Moto G, vitaminas en mg", () => {
    expect(cats("Silla de auto para bebé Chicco")).not.toContain("autos");
    expect(cats("Celular Motorola Moto G85")).not.toContain("autos");
    expect(cats("Vitamina C 500 mg 60 comprimidos")).not.toContain("autos");
  });
});
import { blockedByFilters, dealCategories } from "./categories";

describe("dealCategories", () => {
  it("reconoce ropa interior sin tildes", () => {
    expect(dealCategories("ETAM Sostén N°8 Triángulo Idole Mujer 67% OFF")).toContain("ropa_interior");
    expect(dealCategories("Pack 3 Bóxer algodón")).toContain("ropa_interior");
  });
  it("varias categorías y palabra completa", () => {
    expect(dealCategories("Bloqueador Eucerin 50 FPS")).toEqual(["belleza"]);
    expect(dealCategories("Notebook Lenovo + mouse")).toEqual(["tecnologia"]);
    expect(dealCategories("Botella térmica")).toEqual([]); // "bota" no es "botella"
  });
});

describe("blockedByFilters", () => {
  const none = { include: [], exclude: [], blockWords: [] };
  it("nunca: categoría y palabra", () => {
    expect(blockedByFilters("Sostén push up", { ...none, exclude: ["ropa_interior"] })).toEqual({ blocked: true, why: "Ropa interior" });
    expect(blockedByFilters("Crocs clásicas", { ...none, blockWords: ["crocs"] }).blocked).toBe(true);
  });
  it("solo estas: lo de otras categorías o sin categoría se filtra", () => {
    const f = { ...none, include: ["tecnologia"] };
    expect(blockedByFilters("Audífonos Sony", f).blocked).toBe(false);
    expect(blockedByFilters("Bloqueador Isdin", f).blocked).toBe(true);
    expect(blockedByFilters("algo raro", f).blocked).toBe(true);
  });
  it("sin filtros no bloquea", () => {
    expect(blockedByFilters("Sostén", none).blocked).toBe(false);
  });
});

describe("palabras que no quiere", () => {
  it("singular y plural, con o sin tilde, palabra completa", () => {
    expect(containsAnyWord("Mousepads Gamer XL", ["mousepad"])).toBe("mousepad");
    expect(containsAnyWord("Peluche Stitch 30 cm", ["peluches"])).toBe("peluches");
    expect(containsAnyWord("Camión de juguete", ["camiones"])).toBe("camiones");
    expect(containsAnyWord("Fundas para iPhone 15", ["funda para iphone"])).toBe("funda para iphone");
    expect(containsAnyWord("Taza de café", ["taz", "cama"])).toBeUndefined();
  });
  it("lista escrita a mano", () => {
    expect(parseBlockWords("Peluches, mouse pad y las fundas")).toEqual(["peluches", "mouse pad", "fundas"]);
    expect(parseBlockWords("a, de, 4567 8912 3456 7890")).toEqual([]);
  });
  it.each([
    ["no quiero ver peluches", ["peluches"]],
    ["ya no me mandes más ofertas de mousepads y fundas", ["mousepads", "fundas"]],
    ["no me interesan perfumes", ["perfumes"]],
    ["bloquea genérico", ["genérico"]],
  ])("«%s»", (t, want) => expect(parseBlockRequest(t)).toEqual(want));
  it.each(["paris", "no", "quiero una freidora", "no quiero que me sigas mandando tantas cosas todos los días por favor"])("no es un bloqueo: «%s»", (t) => expect(parseBlockRequest(t)).toBeUndefined());
});
