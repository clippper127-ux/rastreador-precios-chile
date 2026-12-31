import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { providerFromKey, type LlmProvider } from "./llm";
import { parseListingUrl } from "./adapters";
import { groupResults, matchesQuery, mixStores, parseQuery, storeCounts } from "./search";
import { dropKnownFromGoogle, googleShopping, isForeignShop, parseFalabellaSearch, parseGoogleShopping, parseGoogleStores, parseWooSearch, shoppingPrice } from "./shop-search";

const item = JSON.parse(readFileSync(new URL("./capture/__fixtures__/falabella-cmr-search-item.json", import.meta.url), "utf8")) as Record<string, unknown>;
const page = (results: unknown) => `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { results } } })}</script></html>`;

describe("Falabella desde el servidor", () => {
  it("lee resultados y descarta los sin precio", () => {
    const r = parseFalabellaSearch(page([item, { url: "https://www.falabella.com/falabella-cl/product/1/x", displayName: "Sin precio" }, {}]));
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ storeId: "falabella" });
    expect(r[0]!.priceNormal).toBeGreaterThan(0);
  });
  it("página sin datos o rota: vacío", () => {
    expect(parseFalabellaSearch("<html></html>")).toEqual([]);
    expect(parseFalabellaSearch(page(null))).toEqual([]);
  });
});

it("WooCommerce: precio, oferta, texto limpio y moneda", () => {
  const p = { name: "Mouse &amp; Pad <b>RGB</b>", permalink: "https://www.x.cl/p/", is_in_stock: true, prices: { price: "9990", regular_price: "12990", currency_code: "CLP", currency_minor_unit: 0 } };
  const r = parseWooSearch(JSON.stringify([p, { ...p, prices: { ...p.prices, currency_code: "USD" } }]), "web:x.cl");
  expect(r).toHaveLength(1);
  expect(r[0]).toMatchObject({ title: "Mouse & Pad RGB", priceNormal: 12990, priceOffer: 9990, stockStatus: "in_stock" });
});

describe("Google Shopping", () => {
  const data = {
    shopping_results: [
      { title: "Audífonos Sony WH-CH720N", source: "Ripley", price: "$89.990", old_price: "$129.990", product_link: "https://www.google.cl/shopping/product/1", extracted_price: 89.99 },
      { title: "Audífonos Sony WH-CH720N", source: "Falabella.com", price: "$95.990", product_link: "https://www.google.cl/shopping/product/2" },
      { title: "Usado", source: "X", price: "$1.000", product_link: "https://g.co/3", second_hand_condition: "used" },
      { title: "En dólares", source: "X", price: "US$ 20.00", product_link: "https://g.co/4" },
    ],
  };
  it("precios chilenos", () => {
    expect(shoppingPrice("$199.990")).toBe(199990);
    expect(shoppingPrice("CLP 1.199.990,00")).toBe(1199990);
    expect(shoppingPrice("US$ 20.00")).toBeUndefined();
  });
  it("lee y quita lo que ya vino directo de la tienda", () => {
    const r = parseGoogleShopping(data);
    expect(r.map((x) => x.storeId)).toEqual(["google:Ripley", "google:Falabella"]);
    expect(r[0]).toMatchObject({ priceNormal: 129990, priceOffer: 89990 });
    const live = [{ storeId: "falabella", url: "https://f", title: "Audífonos Sony WH-CH720N", priceNormal: 95990, stockStatus: "in_stock" as const }];
    expect(dropKnownFromGoogle(r, live, { falabella: "Falabella" }).map((x) => x.storeId)).toEqual(["google:Ripley"]);
  });
  it("un error nunca muestra la clave", async () => {
    const p = providerFromKey({ provider: "serpapi", key: "secreta123" }) as LlmProvider;
    const net = (async (u: string) => Promise.reject(new Error(`fetch failed ${u}`))) as unknown as typeof fetch;
    await expect(googleShopping(p, "x", net)).rejects.toThrow(/no respondió/);
    const bad = (async () => new Response(JSON.stringify({ error: "Invalid API key: secreta123" }), { status: 401 })) as unknown as typeof fetch;
    const e = await googleShopping(p, "x", bad).catch((x: Error) => x);
    expect((e as Error).message).not.toContain("secreta123");
  });
});

it("«polera negra» calza con «Polera Mujer Negro»", () => {
  expect(matchesQuery(parseQuery("polera negra"), "Polera Algodón Mujer Negro")).toBe(true);
  expect(matchesQuery(parseQuery("polera negra"), "Polera Algodón Mujer Blanca")).toBe(false);
});

it("mezcla las tiendas: una con muchos resultados no tapa a las demás", () => {
  const r = (storeId: string, title: string, priceNormal: number) => ({ storeId, url: `https://${storeId}/${title.replace(/ /g, "-")}`, title, priceNormal, stockStatus: "in_stock" as const });
  const q = parseQuery("mochila");
  const groups = groupResults(
    [r("falabella", "Mochila Roja Escolar", 1000), r("falabella", "Mochila Trekking Verde", 2000), r("falabella", "Mochila Notebook Gris", 3000), r("hites", "Mochila Azul Infantil", 9000), r("jumbo", "Mochila Playa Rayada", 8000)],
    q,
  );
  const mixed = mixStores(groups);
  expect(mixed).toHaveLength(5);
  expect(new Set(mixed.slice(0, 3).map((g) => g.items[0]!.storeId)).size).toBe(3);
  expect(storeCounts(mixed)[0]).toEqual({ storeId: "falabella", count: 3 });
});

it("Google Shopping: junta la misma tienda y descarta importadoras extranjeras", () => {
  const it = (source: string) => ({ title: "Audífonos Sony", source, price: "$59.990", product_link: "https://www.google.cl/x" });
  const got = parseGoogleShopping({ shopping_results: ["mercadolibre.cl", "Mercadolibre.cl", "ubuy.cl", "Desertcart.ae", "코스코", "Falabella.com", "Sony Chile"].map(it) });
  expect(got.map((r) => r.storeId.slice(7))).toEqual(["Mercado Libre", "Falabella", "Sony Chile"]);
});

it("nada internacional: tiendas de otro país fuera, chilenas con nombre parecido dentro", () => {
  for (const s of ["EBay - item_title_google_cloud", "eBay", "Runnerinn", "Dressinn.com", "Care to Beauty", "SweetCare", "GoSupps Beauty", "AliExpress", "Amazon.com", "Farfetch", "Ubuy Chile"]) expect(isForeignShop(s), s).toBe(true);
  for (const s of ["Falabella.com", "Mercado Libre", "PlusSport", "Winpy", "Sallybeauty", "Beauty.plus", "Kitchencenter", "Outlet Chile", "Paris.cl"]) expect(isForeignShop(s), s).toBe(false);
});

it("Falabella: marca la compra internacional; Sodimac usa el mismo lector", () => {
  const far = { ...item, url: "https://www.falabella.com/falabella-cl/product/9/x", availability: { internationalShipping: "Compra internacional" } };
  expect(parseFalabellaSearch(page([{ ...item, availability: { internationalShipping: "" } }, far])).map((r) => !!r.international)).toEqual([false, true]);
  const s = parseFalabellaSearch(page([{ ...item, url: "https://www.sodimac.cl/sodimac-cl/articulo/117733586/taladro?exp=so_com" }]), "sodimac");
  expect(s[0]!.storeId).toBe("sodimac");
  expect(s[0]!.url).toMatch(/sodimac\.cl\/sodimac-cl\/articulo\/117733586\/taladro$/);
  expect(parseListingUrl(s[0]!.url)).toMatchObject({ ok: true, storeId: "sodimac" });
});

it("la tienda propia de la marca cuenta como marca; una multitienda no", () => {
  const it = (source: string) => ({ title: "Polera Oversize Negra", source, price: "$24.990", product_link: `https://www.google.cl/${source}` });
  const got = parseGoogleShopping({ shopping_results: ["Froens", "Paris"].map(it) });
  expect(groupResults(got, parseQuery("polera froens oversize")).flatMap((g) => g.items.map((i) => i.storeId))).toEqual(["google:Froens"]);
});

it("ficha de Google: links directos de tiendas chilenas, limpios y por precio", () => {
  const s = (name: string, price: string, link: string) => ({ name, price, link, title: "Audífonos Sony WH-CH720N" });
  const got = parseGoogleStores({
    product_results: {
      stores: [
        s("Falabella.com", "$59.990", "https://www.falabella.com/falabella-cl/product/prod103942535/Audifonos?srsltid=abc"),
        s("Sony Chile", "$5,000.00", "https://store.sony.cl/wh-ch720n/p"),
        s("Paris.cl", "$57.990", "https://www.paris.cl/audifonos-azul-453234999.html?utm_source=google&srsltid=x"),
        s("Ubuy", "$99.990", "https://www.ubuy.cl/x"),
        s("Otra", "$49.990", "https://tienda.com.ar/x"),
        s("Mala", "$49.990", "javascript:alert(1)"),
      ],
    },
  });
  expect(got.map((g) => [g.store, g.price])).toEqual([["Paris", 57990], ["Falabella", 59990]]);
  expect(got.every((g) => !g.url.includes("srsltid") && !g.url.includes("utm_"))).toBe(true);
});

it("ficha de Falabella con «prod» (la que enlaza Google) se puede seguir", () => {
  expect(parseListingUrl("https://www.falabella.com/falabella-cl/product/prod103942535/Audifonos")).toMatchObject({ ok: true, storeId: "falabella" });
});

describe("Falabella salta a la ficha cuando hay un solo resultado", () => {
  const ficha = (pd: object, purchaseable = true) =>
    `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
      props: { pageProps: { productData: { id: "155599873", slug: "licuadora-somela", name: "Licuadora", brandName: "SOMELA", primaryVariantId: "155599874", isOutOfStock: false, internationalShipping: { applicable: false }, variants: [{ id: "155599874", name: "Licuadora Somela PB260", isPurchaseable: purchaseable, prices: [{ type: "internetPrice", price: ["27.990"] }, { type: "normalPrice", price: ["34.990"], crossed: true }] }], ...pd } } },
    })}</script>`;
  it("la lee como un resultado, con su stock", () =>
    expect(parseFalabellaSearch(ficha({}))).toMatchObject([{ storeId: "falabella", url: "https://falabella.com/falabella-cl/product/155599873/licuadora-somela", title: "Licuadora Somela PB260", priceNormal: 34990, priceOffer: 27990, stockStatus: "in_stock" }]));
  it("sin stock e internacional", () => {
    expect(parseFalabellaSearch(ficha({ isOutOfStock: true }))[0]?.stockStatus).toBe("out_of_stock");
    expect(parseFalabellaSearch(ficha({}, false))[0]?.stockStatus).toBe("out_of_stock");
    expect(parseFalabellaSearch(ficha({ internationalShipping: { applicable: true } }))[0]?.international).toBe(true);
  });
});
