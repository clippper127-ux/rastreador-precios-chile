import { describe, expect, it } from "vitest";
import { platformOf, siteSearch, siteSearchTemplate } from "./site-search";

const answer = (body: unknown, status = 200) => {
  const asked: string[] = [];
  return { asked, fetch: async (u: string) => (asked.push(u), new Response(JSON.stringify(body), { status })) };
};
const store = (template: string | null) => ({ id: "web:tienda.cl", name: "Tienda", domain: "tienda.cl", template });

describe("buscador de tiendas agregadas", () => {
  it("reconoce la plataforma por la ficha", () => {
    expect(platformOf('<link href="https://cdn.shopify.com/s/x.css">')).toBe("shopify");
    expect(platformOf('<body class="single woocommerce woocommerce-page">')).toBe("woo");
    expect(platformOf('<img src="https://tienda.vtexassets.com/a.jpg">')).toBe("vtex");
    expect(platformOf("<html></html>")).toBeUndefined();
  });

  it("Shopify: busca en el origen de la tienda", async () => {
    const net = answer({ resources: { results: { products: [{ title: "Polera Negra", handle: "polera", price: "9990", compare_at_price_max: "14990" }] } } });
    const r = await siteSearch(store(siteSearchTemplate("shopify", "https://tienda.cl")))!.search("polera negra", net);
    expect(net.asked[0]).toContain("https://tienda.cl/search/suggest.json?q=polera%20negra");
    expect(r[0]).toMatchObject({ storeId: "web:tienda.cl", url: "https://tienda.cl/products/polera", priceNormal: 14990, priceOffer: 9990 });
  });

  it("WooCommerce y VTEX", async () => {
    const woo = answer([{ name: "Polera", permalink: "https://tienda.cl/polera", prices: { price: "9990", regular_price: "9990", currency_code: "CLP", currency_minor_unit: 0 } }]);
    expect(await siteSearch(store(siteSearchTemplate("woo", "https://tienda.cl")))!.search("polera", woo)).toMatchObject([{ priceNormal: 9990 }]);
    const vtex = answer([{ productName: "Polera", link: "https://tienda.cl/polera/p", items: [{ sellers: [{ commertialOffer: { Price: 7990, ListPrice: 9990, AvailableQuantity: 3 } }] }] }]);
    expect(await siteSearch(store(siteSearchTemplate("vtex", "https://tienda.cl")))!.search("polera", vtex)).toMatchObject([{ priceNormal: 9990, priceOffer: 7990 }]);
  });

  it("una dirección cualquiera no se busca, y un error no pasa por «sin resultados»", async () => {
    expect(siteSearch(store("https://tienda.cl/search?q={query}"))).toBeUndefined();
    expect(siteSearch(store(null))).toBeUndefined();
    await expect(siteSearch(store(siteSearchTemplate("woo", "https://tienda.cl")))!.search("x", answer({}, 403))).rejects.toThrow("403");
  });
});
