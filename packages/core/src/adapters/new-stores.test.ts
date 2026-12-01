import { describe, expect, it } from "vitest";
import { collapseSimilar, groupResults, parseQuery, styleCodes } from "../search";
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

  it("mismo modelo en Vans, Zapatos.cl y Belsport: una sola tarjeta con las tres tiendas", () => {
    const r = (storeId: string, url: string, title: string, price: number) => ({ storeId, url, title, brand: "Vans", priceNormal: price, stockStatus: "in_stock" as const });
    const groups = groupResults(
      [
        r("vans", "https://www.vans.cl/products/zapatilla-unisex-brooklyn-ls-vans-vn000d7qba2-n12", "Zapatilla Hombre Brooklyn Negro Vans", 29990),
        r("zapatos", "https://zapatos.cl/zapatilla-unisex-brooklyn-ls-vans-vn000d7qba2-n12/p", "Zapatilla Adulto Brooklyn Negro Vans", 59990),
        r("belsport", "https://belsport.cl/Categories/x/Zapatillas-Urbanas-Vans-Hombre-Brooklyn-Negro/p/VN000D7QBA2420", "Zapatillas Urbanas Vans Hombre Brooklyn Negro", 45990),
        r("vans", "https://www.vans.cl/products/zapatilla-mujer-brooklyn-ls-vans-vn000d7ubka-elt", "Zapatilla Mujer Brooklyn Negro Vans", 29990),
      ],
      parseQuery("vans brooklyn hombre"),
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]!.items.map((i) => i.storeId)).toEqual(["vans", "belsport", "zapatos"]);
    expect(styleCodes({ url: "https://www.ofertasshark.cl/product/67d9a5474dbfd8b2fca2932a/x" })).toEqual([]);
  });

  it("Mercado Libre: publicaciones casi iguales se juntan; colores de Vans con código distinto no", () => {
    const ml = (title: string, price: number, n: number) => ({
      storeId: "mercadolibre",
      url: `https://articulo.mercadolibre.cl/MLC-${n}-zapatillas-_JM`,
      title,
      priceNormal: 147903,
      priceOffer: price,
      stockStatus: "in_stock" as const,
    });
    const res = collapseSimilar([
      ml("Zapatillas Bajas Shoe Vans Brooklyn Ls Para Hombre, Color Ne", 20323, 1),
      ml("Zapatillas Bajas Shoe Vans Brooklyn Ls Para Hombre, Talla Bl", 20323, 2),
      ml("Zapatillas Bajas Shoe Vans Brooklyn Ls Para Hombre, Gamuza Y", 20354, 3),
      ml("Zapatillas Bajas Shoe Vans Brooklyn Ls Para Hombre 7.5 After", 20354, 4),
      ml("Polera Vans Classic Negra", 15990, 5),
    ]);
    expect(res).toHaveLength(2);
    expect(res.find((r) => /Brooklyn/.test(r.title))?.similar).toBe(3);

    const v = (code: string) => ({ storeId: "vans", url: `https://www.vans.cl/products/zapatilla-unisex-brooklyn-ls-vans-${code}`, title: "Zapatilla Adulto Brooklyn Negro Vans", priceNormal: 29990, stockStatus: "in_stock" as const });
    expect(collapseSimilar([v("vn000d7qb9m-gu8"), v("vn000d7qbka-elt")])).toHaveLength(2);
  });

  it("links de anuncios: se limpia el tracking y en Shopify el query completo", () => {
    expect(
      parseListingUrl(
        "https://vans.cl/products/zapatilla-unisex-brooklyn-ls-vans-vn000d7qba2-n12?country=CL&currency=CLP&gad_campaignid=1&hsa_acc=2&variant=45601601552582",
      ),
    ).toMatchObject({ ok: true, url: "https://vans.cl/products/zapatilla-unisex-brooklyn-ls-vans-vn000d7qba2-n12" });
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
