import { describe, expect, it } from "vitest";
import { adapterById } from "./index";
import { parseGenericProduct, siteName, siteStoreId } from "./generic";

const LD = `<html><head><meta property="og:site_name" content="Tienda Zapatillas"></head><body>
<script type="application/ld+json">{"@type":"Product","name":"Zapatilla Brooklyn Negro","brand":{"@type":"Brand","name":"Vans"},
"offers":{"@type":"Offer","price":45990,"priceCurrency":"CLP","availability":"https://schema.org/InStock"}}</script>
<h1>Zapatilla Brooklyn Negro</h1><span class="price line-through">$64.990</span><span>$45.990</span></body></html>`;

const META = `<html><head><meta property="og:title" content="Polerón Básico Gris">
<meta property="og:image" content="https://cdn.tienda.cl/a.jpg"><meta property="product:price:amount" content="19990">
<meta property="product:price:currency" content="CLP"><meta property="product:availability" content="out of stock"></head></html>`;

describe("tiendas agregadas desde la web", () => {
  it("JSON-LD + tachado: precio antes y ahora", () => {
    expect(parseGenericProduct(LD, "https://tienda.cl/p/1", "web:tienda.cl")).toMatchObject({
      title: "Zapatilla Brooklyn Negro",
      brand: "Vans",
      priceNormal: 64990,
      priceOffer: 45990,
      stockStatus: "in_stock",
    });
    expect(siteName(LD, "www.tienda.cl")).toBe("Tienda Zapatillas");
  });

  it("solo metadatos de precio (og/product)", () => {
    expect(parseGenericProduct(META, "https://tienda.cl/p/2", "web:tienda.cl")).toMatchObject({
      title: "Polerón Básico Gris",
      priceNormal: 19990,
      imageUrl: "https://cdn.tienda.cl/a.jpg",
      stockStatus: "out_of_stock",
    });
  });

  it("sin precio publicado: error claro (no inventa)", () => {
    expect(() => parseGenericProduct("<html><h1>Algo</h1></html>", "https://x.cl/a", "web:x.cl")).toThrow(/formato estándar/);
  });

  it("precio en otra moneda no se toma", () => {
    const usd = META.replace("CLP", "USD");
    expect(() => parseGenericProduct(usd, "https://x.cl/a", "web:x.cl")).toThrow();
  });

  it("id y adaptador de la tienda", () => {
    expect(siteStoreId("www.Belsport.cl")).toBe("web:belsport.cl");
    expect(adapterById("web:tienda.cl")?.domain).toBe("tienda.cl");
    expect(adapterById("web:tienda.cl")?.matchesUrl("https://www.tienda.cl/p/1")).toBe(true);
  });
});
