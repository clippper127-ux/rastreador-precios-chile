import { describe, expect, it } from "vitest";
import { collapseSimilar, matchesQuery, parseQuery, variantConflict } from "./search";
import { hostName, isWellKnownStore, webStorePages } from "./web-stores";

const q = parseQuery("cera loreal tecni art");
const page = (url: string, title: string) => ({ url, title });

describe("webStorePages", () => {
  it("deja una ficha por tienda chilena y quita listados, redes, otros países y las conocidas", () => {
    const got = webStorePages(
      [
        page("https://lkstudio.cl/products/loreal-tecni-art-cera-web", "LOREAL - TECNI ART – Lkstudio"),
        page("https://www.salonesther.cl/productos/loreal-tecni-art-cera-web-150-ml-17f4s?utm_source=x", "Loreal Tecni Art Cera Web 150 Ml - Salón Esther"),
        page("https://www.salonesther.cl/productos/otra-loreal-tecni-art-cera", "Loreal Tecni Art Cera"),
        page("https://simple.ripley.cl/cera-loreal-professionnel-tecni-art-web-150-ml-mpm1", "CERA L'ORÉAL PROFESSIONNEL TECNI ART WEB 150 ML"),
        page("https://listado.mercadolibre.cl/cera-loreal", "Cera Loreal tecni art"),
        page("https://www.falabella.com/falabella-cl/product/1/Cera-Tecni-Art-Loreal", "Cera Tecni Art Loreal"),
        page("https://www.ulta.com.mx/p/cera-loreal-tecni-art", "Cera Loreal Tecni Art"),
        page("https://cosmetic.cl/products/cera-loreal-tecni-art", "Cera Loreal Tecni Art"),
        page("https://sallybeauty.cl/cera-loreal-tecni-art/p", "Cera Loreal Tecni Art"),
        page("https://otra.cl/collections/cera-loreal-tecni-art", "Cera Loreal Tecni Art"),
        page("https://perfumes.cl/producto/shampoo-loreal", "Shampoo Loreal"),
      ],
      q,
      new Set(["sallybeauty.cl"]),
    );
    expect(got.map((p) => [p.host, p.readable])).toEqual([
      ["lkstudio.cl", true],
      ["salonesther.cl", true],
      ["simple.ripley.cl", false],
    ]);
    expect(got[1]!.url).toBe("https://www.salonesther.cl/productos/loreal-tecni-art-cera-web-150-ml-17f4s");
    expect(got[1]!.title).toBe("Loreal Tecni Art Cera Web 150 Ml");
    expect(hostName("simple.ripley.cl")).toBe("Ripley");
  });
});

it("distingue las tiendas conocidas", () => {
  for (const s of ["Paris", "Sallybeauty.cl", "Mercado Libre", "La Polar", "Tienda Samsung Chile", "Farmacias Ahumada"]) expect(isWellKnownStore(s), s).toBe(true);
  for (const s of ["Dileyn", "Mash Store", "Le´Salon", "Abcreativa", "Parisina"]) expect(isWellKnownStore(s), s).toBe(false);
});

it("las publicaciones juntadas de Mercado Libre se pueden ver todas", () => {
  const ml = (n: number, priceNormal: number) => ({ storeId: "mercadolibre", url: `https://mercadolibre.cl/p/MLC${n}`, title: "Cera Web Tecni Art 150ml Loreal Professionnel", priceNormal, stockStatus: "in_stock" as const });
  const [one, ...rest] = collapseSimilar([ml(1, 22990), ml(2, 19490), ml(3, 23690)]);
  expect(rest).toHaveLength(0);
  expect([one!.priceNormal, one!.similar]).toEqual([19490, 2]);
  expect(one!.others!.map((o) => o.price)).toEqual([22990, 23690]);
});

it("un pack de 2 no se junta con la unidad", () => {
  expect(variantConflict("Pack de 2 Unidades Tecni Art Web 150ml", "Cera Tecni Art Web 150 ml")).toBe(true);
  expect(variantConflict("Cera Tecni Art Web 150ml", "Cera Tecni Art Web 150 ml")).toBe(false);
  expect(variantConflict("Kit Shampoo 300ml + Cera Web Tecni Art 150ml", "Cera Tecni Art Web 150 ml")).toBe(true);
  expect(variantConflict("Paracetamol 500mg 16 un", "Paracetamol 500mg")).toBe(false);
});

it("la misma cera escrita de otra forma también calza", () => {
  expect(matchesQuery(q, "L'ORÉAL PROFESSIONNEL Cera Web Definición Tecniart 150Ml")).toBe(true);
  expect(matchesQuery(q, "Pasta Flex Web Tecni Art 150 ml – L’Oréal Professionnel")).toBe(true);
  expect(matchesQuery(q, "Gel Fix Max Tecni Art 200 ml – L’Oréal Professionnel")).toBe(false);
  expect(matchesQuery(parseQuery("cera"), "Pasta de dientes")).toBe(false);
});
