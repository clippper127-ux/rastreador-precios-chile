import { describe, expect, it } from "vitest";
import { groupResults, parseQuery } from "../search";
import { parseListingUrl } from "./index";
import { parseShopifyProduct, parseShopifySuggest, shopifyHandle, vans } from "./shopify";

const cfg = { id: "vans", name: "Vans", domain: "vans.cl", brand: "Vans" };

// Forma real de /products/<handle>.js de vans.cl (recortada): precios en centavos.
const PRODUCT = JSON.stringify({
  title: "Zapatilla Hombre Brooklyn Negro Vans",
  handle: "zapatilla-unisex-brooklyn-ls-vans-vn000d7qba2-n12",
  vendor: "vanscl",
  tags: ["Hombre", "Negro", "VANS_CALZADO_UNISEX"],
  price: 2999000,
  compare_at_price: 5999000,
  available: true,
  featured_image: "//cdn.shopify.com/s/files/1/0712/8439/2134/files/VN000D7QBA2_N12_1.jpg?v=1",
  variants: [
    { available: false, sku: "5237015", barcode: "197643214984" },
    { available: true, sku: "5237016", barcode: "197643215233" },
  ],
});

// Forma real de /search/suggest.json (recortada): precios en pesos, como texto.
const SUGGEST = JSON.stringify({
  resources: {
    results: {
      products: [
        { title: "Zapatilla Adulto Brooklyn Negro Vans", handle: "brooklyn-adulto", url: "/products/brooklyn-adulto?_pos=1", price: "29990", compare_at_price_max: "64990", available: true, image: "https://cdn.shopify.com/a.jpg", tags: ["Hombre", "Mujer", "Unisex", "Brooklyn"] },
        { title: "Zapatilla Hombre Brooklyn Negro Vans", handle: "brooklyn-hombre", url: "/products/brooklyn-hombre", price: "29990", compare_at_price_max: "59990", available: true, tags: ["Hombre"] },
        { title: "Zapatilla Mujer Brooklyn Negro Vans", handle: "brooklyn-mujer", url: "/products/brooklyn-mujer", price: "29990", compare_at_price_max: "59990", available: true, tags: ["Mujer"] },
        { title: "Zapatilla Niño Brooklyn Negro Vans", handle: "brooklyn-nino", url: "/products/brooklyn-nino", price: "44990", compare_at_price_max: "64990", available: false, tags: [] },
      ],
    },
  },
});

describe("Shopify (vans.cl)", () => {
  it("ficha: precio normal y oferta desde centavos, foto https, stock", () => {
    const s = parseShopifyProduct(PRODUCT, "https://www.vans.cl/collections/hombre/products/zapatilla-unisex-brooklyn-ls-vans-vn000d7qba2-n12?variant=1", cfg);
    expect(s).toMatchObject({
      url: "https://www.vans.cl/products/zapatilla-unisex-brooklyn-ls-vans-vn000d7qba2-n12",
      title: "Zapatilla Hombre Brooklyn Negro Vans",
      brand: "Vans",
      priceNormal: 59990,
      priceOffer: 29990,
      stockStatus: "in_stock",
      imageUrl: "https://cdn.shopify.com/s/files/1/0712/8439/2134/files/VN000D7QBA2_N12_1.jpg?v=1",
    });
    expect(s.ean).toBeUndefined(); // varias tallas: no hay un solo código de barras
  });

  it("búsqueda: resultados con precio, stock y etiquetas de género", () => {
    const r = parseShopifySuggest(SUGGEST, cfg);
    expect(r).toHaveLength(4);
    expect(r[0]).toMatchObject({ url: "https://www.vans.cl/products/brooklyn-adulto", priceNormal: 64990, priceOffer: 29990, keywords: ["Hombre", "Mujer", "Unisex"] });
    expect(r[3]?.stockStatus).toBe("out_of_stock");
  });

  it('"vans brooklyn hombre": muestra hombre y unisex, oculta mujer y niño', () => {
    const groups = groupResults(parseShopifySuggest(SUGGEST, cfg), parseQuery("vans brooklyn hombre"));
    expect(groups.map((g) => g.title).sort()).toEqual(["Zapatilla Adulto Brooklyn Negro Vans", "Zapatilla Hombre Brooklyn Negro Vans"]);
  });

  it('"vans brooklyn mujer" y sin género', () => {
    const r = parseShopifySuggest(SUGGEST, cfg);
    expect(groupResults(r, parseQuery("vans brooklyn mujer")).map((g) => g.title).sort()).toEqual([
      "Zapatilla Adulto Brooklyn Negro Vans",
      "Zapatilla Mujer Brooklyn Negro Vans",
    ]);
    expect(groupResults(r, parseQuery("vans brooklyn"))).toHaveLength(4);
    expect(groupResults(r, parseQuery("zapatillas niños brooklyn")).map((g) => g.title)).toEqual(["Zapatilla Niño Brooklyn Negro Vans"]);
  });

  it("ficha: precio desde la búsqueda por código; 429 frena la tienda", async () => {
    const ok = { fetch: async () => new Response(SUGGEST, { status: 200 }) };
    const s = await vans.getProduct("https://www.vans.cl/collections/hombre/products/brooklyn-hombre?variant=9", ok);
    expect(s).toMatchObject({ url: "https://www.vans.cl/products/brooklyn-hombre", priceNormal: 59990, priceOffer: 29990, stockStatus: "in_stock", source: "server" });
    await expect(vans.getProduct("https://www.vans.cl/products/no-existe", ok)).rejects.toMatchObject({ kind: "not_found" });
    const limited = { fetch: async () => new Response("Too many requests", { status: 429 }) };
    await expect(vans.getProduct("https://www.vans.cl/products/brooklyn-hombre", limited)).rejects.toMatchObject({ kind: "blocked" });
  });

  it("reconoce el link de la tienda", () => {
    expect(shopifyHandle("https://www.vans.cl/products/abc-123")).toBe("abc-123");
    expect(parseListingUrl("https://www.vans.cl/products/abc-123")).toMatchObject({ ok: true, storeId: "vans", mode: "server" });
    expect(parseListingUrl("https://www.vans.cl/collections/hombre")).toMatchObject({ ok: false, reason: "not_product" });
  });
});
