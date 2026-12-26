import { expect, it } from "vitest";
import { couponSite, productSites } from "./offer-sites";

it("productSites: la búsqueda va escrita en el link, con símbolos incluidos", () => {
  expect(productSites(" crema L'Oréal 50% & más ").map((s) => new URL(s.url).searchParams.get("q"))).toEqual(["crema L'Oréal 50% & más", "crema L'Oréal 50% & más"]);
});

it("couponSite: la página de la tienda, o la portada si no existe", () => {
  expect(couponSite("Mercado Libre")).toMatchObject({ url: "https://buscaofertachile.cl/cupon-mercado-libre-hoy/", exact: true });
  expect(couponSite("paris.cl").url).toBe("https://buscaofertachile.cl/codigo-descuento-paris/");
  expect(couponSite("Palumbo")).toMatchObject({ url: "https://buscaofertachile.cl/", exact: false });
  expect(couponSite("constructor").exact).toBe(false);
});
