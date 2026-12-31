import { describe, expect, it } from "vitest";
import { parseShoppingLine, pickBasket, summarizeBasket } from "./basket";
import { couponFor, judge, parseJudge } from "./radar/judge";
import { parseAcuentaSearch, parseAhumadaSearch } from "./shop-search";
import type { SearchResult } from "./types";

const r = (title: string, priceNormal: number, extra: Partial<SearchResult> = {}): SearchResult => ({ storeId: "x", url: `https://x.cl/${encodeURIComponent(title)}`, title, priceNormal, stockStatus: "in_stock", ...extra });

describe("lista de compras", () => {
  it.each([
    ["2 leche sin lactosa 1 litro", { name: "leche sin lactosa 1 litro", qty: 2 }],
    ["- arroz x3", { name: "arroz", qty: 3 }],
    ["pan de molde", { name: "pan de molde", qty: 1 }],
    ["12 huevos", { name: "huevos 12 un", qty: 1 }],
    ["1 kg de arroz", { name: "1 kg de arroz", qty: 1 }],
    ["3x detergente ariel 3 litros", { name: "detergente ariel 3 litros", qty: 3 }],
  ])("«%s»", (t, want) => expect(parseShoppingLine(t)).toEqual(want));
  it.each(["", "123", "4567 8912 3456 7890"])("no es un producto: «%s»", (t) => expect(parseShoppingLine(t)).toBeUndefined());

  it("compara el mismo tamaño aunque no lo digas", () => {
    const picks = pickBasket("arroz", {
      jumbo: [r("Arroz Tucapel 1 kg", 1590), r("Arroz Miraflores 5 kg", 6990), r("Arroz sachet 100 g", 390)],
      acuenta: [r("Arroz Tucapel 1 kg", 1390), r("Arroz Banquete 1 kg", 1290)],
      santaisabel: [r("Arroz Miraflores 5 kg", 6590)],
    });
    expect(picks.jumbo).toMatchObject({ price: 1590 });
    expect(picks.acuenta).toMatchObject({ price: 1290 });
    expect(picks.santaisabel).toMatchObject({ price: 6590, otherSize: "5 kg" });
  });
  it("respeta el tamaño pedido y descarta lo agotado y lo que no es", () => {
    const picks = pickBasket("leche descremada 1 litro", {
      a: [r("Leche Descremada 1 L", 1090), r("Leche Descremada 1 L oferta", 900, { stockStatus: "out_of_stock" }), r("Leche Entera 1 L", 800), r("Leche Descremada 200 ml", 300)],
      b: [r("Yogurt", 200)],
    });
    expect(picks).toEqual({ a: { title: "Leche Descremada 1 L", price: 1090, url: expect.any(String) } });
  });
  it("«arroz» no es galletas de arroz; la marca adelante no molesta", () => {
    const picks = pickBasket("arroz", { a: [r("Galletitas de arroz 100 g", 800)], b: [r("Cuisine & Co - Arroz Grado 1 1 kg", 1500), r("Tucapel Arroz 1 kg", 1600, { brand: "Tucapel" })] });
    expect(Object.keys(picks)).toEqual(["b"]);
    expect(picks.b!.price).toBe(1500);
  });
  it("si nadie lo tiene en ese tamaño, el más parecido y lo dice", () => {
    const picks = pickBasket("detergente ariel 3 litros", { a: [r("Detergente Líquido Ariel 2,8 L", 9990), r("Detergente Líquido Ariel 400 ml", 1990)], b: [r("Detergente Omo 3 L", 7990)] });
    expect(picks).toEqual({ a: expect.objectContaining({ price: 9990, otherSize: "2,8 L" }) });
  });
  it("mejor tienda y cuánto se ahorra repartiendo", () => {
    const p = (price: number) => ({ title: "x", price, url: "https://x.cl" });
    const s = summarizeBasket(
      [
        { name: "leche", qty: 2, picks: { a: p(1000), b: p(900) } },
        { name: "arroz", qty: 1, picks: { a: p(1500), b: p(2000) } },
        { name: "pañales", qty: 1, picks: { c: p(9000) } },
        { name: "caviar", qty: 1, picks: {} },
      ],
      ["a", "b", "c"],
    );
    expect(s.stores.map((t) => [t.store, t.total, t.found])).toEqual([["a", 3500, 2], ["b", 3800, 2], ["c", 9000, 1]]);
    expect(s.split.total).toBe(1800 + 1500 + 9000);
    expect(s.splitSaves).toBe(200);
    expect(s.nowhere).toEqual(["caviar"]);
    expect(s.stores.map((t) => t.versusTop)).toEqual([undefined, { items: 2, diff: 300 }, undefined]);
  });
});

describe("¿conviene?", () => {
  const h = { min: 30000, minAt: new Date("2026-12-10T12:00:00Z"), days: 3 };
  const at = (price: number, store = "Hites") => ({ store, price, url: "https://x.cl" });
  it("otra tienda más barata gana; un precio absurdo no cuenta", () => {
    expect(judge({ price: 40000, others: [at(35000)], history: h })).toMatchObject({ level: "no", cheaper: { store: "Hites" } });
    expect(judge({ price: 40000, others: [at(9000)] }).level).not.toBe("no");
  });
  it("historial: esperar o comprar", () => {
    expect(judge({ price: 40000, others: [], history: h })).toMatchObject({ level: "espera" });
    expect(judge({ price: 30000, others: [at(30000)], history: h })).toMatchObject({ level: "si" });
    expect(judge({ price: 25000, others: [], history: h }).headline).toContain("$30.000");
  });
  it("sin datos no inventa", () => {
    expect(judge({ price: 40000, others: [] }).level).toBe("nose");
    expect(judge({ others: [] }).level).toBe("nose");
    expect(judge({ price: 40000, others: [at(45000)] })).toMatchObject({ level: "si" });
  });
  it.each([
    ["¿conviene la freidora oster 5 l a 34.990?", { title: "freidora oster 5 l", price: 34990 }],
    ["vale la pena comprar un iphone 15 por 500 lucas", { title: "iphone 15", price: 500000 }],
    ["es buen precio $19.990 mouse logitech g203", { title: "mouse logitech g203", price: 19990 }],
    ["conviene ps5 slim?", { title: "ps5 slim" }],
  ])("«%s»", (t, want) => expect(parseJudge(t)).toEqual(want));
  it("otra cosa no es esa pregunta", () => expect(parseJudge("avísame si sale una freidora")).toBeUndefined());
});

it("cupón de la tienda: compra mínima y categoría", () => {
  const c = (code: string, benefit: string | null, minPurchase: number | null = null, store = "Falabella") => ({ code, store, benefit, minPurchase });
  const tv = { title: "Smart TV Samsung 55 pulgadas", price: 300000, store: "Falabella.com" };
  expect(couponFor(tv, [c("ZAPA20", "20% en zapatillas"), c("MIN500", "10%", 500000), c("TODO10", "10% en toda la tienda")])?.code).toBe("TODO10");
  expect(couponFor(tv, [c("OTRA", "10%", null, "Paris")])).toBeUndefined();
  // La categoría puede venir solo en el código.
  const blender = { title: "Licuadora Somela Pb260 Nutriexpert", price: 27990, store: "Falabella" };
  expect(couponFor(blender, [c("SUPLEMENTOS20", "20% off pagando con CMR")])).toBeUndefined();
  expect(couponFor(blender, [c("ELECTRO15", "15%")])?.code).toBe("ELECTRO15");
  expect(couponFor({ title: "Creatina suplemento 1 kg", price: 45000, store: "Falabella" }, [c("SUPLEMENTOS20", "20% off")])?.code).toBe("SUPLEMENTOS20");
});

describe("buscadores nuevos (formato real, 2026-12-24)", () => {
  it("Acuenta", () => {
    const data = `x:{"name":"Leche en Polvo Descremada Bolsa 800 g Colun","price":7590,"photosUrl":"$e6","unit":"Unidad","sku":"693517","isActive":true,"slug":"leche-polvo-descremada-bolsa-800-g-colun-693517","brand":"Colun","stock":21,"isAvailable":true} y:{"name":"Leche \\"Extra\\" 1 L","price":990,"photosUrl":"$1","slug":"leche-extra-1","brand":"","isAvailable":false}`;
    const html = `<script>self.__next_f.push([1,${JSON.stringify(data.slice(0, 90))}])</script><script>self.__next_f.push([1,${JSON.stringify(data.slice(90))}])</script>`;
    const got = parseAcuentaSearch(html, "web:acuenta.cl");
    expect(got.map((x) => [x.title, x.priceNormal, x.brand, x.stockStatus])).toEqual([
      ["Leche en Polvo Descremada Bolsa 800 g Colun", 7590, "Colun", "in_stock"],
      ['Leche "Extra" 1 L', 990, undefined, "out_of_stock"],
    ]);
  });
  it("Ahumada", () => {
    const html = `<div class="product product-tile-wrapper h-100" data-pid="7478"><img class="tile-image" src="https://www.farmaciasahumada.cl/7478.jpg?a=1&amp;b=2"/><span class="preccio-fracionado">$ 72.730 x 100 gramos</span><div class="pdp-link"> <a class="link" href="/nistaglos-x-30-g-crema-topica-7478.html">Nistaglos x 30 g Crema T&oacute;pica</a></div><div class="price"> <span class="d-block default-price"> <span class="sales d-flex "> <div class="promotion-badge-container"> $21.819 </div></span><span class="strike-through list"> $27.990 </span></div></div>`;
    expect(parseAhumadaSearch(html, "web:farmaciasahumada.cl")).toEqual([
      expect.objectContaining({ title: "Nistaglos x 30 g Crema Tópica", priceNormal: 27990, priceOffer: 21819, url: "https://www.farmaciasahumada.cl/nistaglos-x-30-g-crema-topica-7478.html", imageUrl: "https://www.farmaciasahumada.cl/7478.jpg?a=1&b=2" }),
    ]);
  });
});
