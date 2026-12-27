import { describe, expect, it } from "vitest";
import { appliesTo, mergePromos } from "./coupon-hunt";
import { splitServices } from "./hunt-summary";
import { benefitDetail, isBankPage, officialFirst, parseEncuentraTuDescuento, parseFalabella, parseItau, parseSecurity } from "./bank-benefits";

const today = "2026-12-26";

const falabella = (o: { name: string; link: string; days: string[]; center?: string; bottom?: string; description?: string; end?: string }) =>
  JSON.stringify({
    benefitCard: { title: "Dcto", description: o.description ?? "Exclusivo presencial", linkUrl: o.link, discountDays: o.days, topDiscountText: "", centerDiscountText: o.center ?? "40%", bottomDiscountText: o.bottom ?? "Sin Tope", initDate: "2026-01-01T03:00:00.000Z", endDate: o.end ?? "2026-12-31T23:00" },
    creditCards: ["CMR Mastercard"],
    commerceName: o.name,
  }).replace(/"/g, '\\"');

describe("Banco Falabella", () => {
  const html = [
    falabella({ name: "Palumbo", link: "/descuentos/detalle/palumbo", days: ["Miércoles"] }),
    falabella({ name: "Palumbo", link: "/descuentos/detalle/palumbo", days: ["Miércoles"] }),
    falabella({ name: "Palumbo", link: "/descuentos/detalle/palumbo-mallplaza", days: ["Jueves"], description: "Exclusivo presencial en Mallplaza" }),
    falabella({ name: "Paris texas", link: "/descuentos/detalle/paris-texas", days: ["Lunes"] }),
    falabella({ name: "Hands \\u0026 Company", link: "/descuentos/detalle/hands", days: [], end: "2027-01-01T02:00:00.000Z" }),
    falabella({ name: "Tottus", link: "/descuentos/detalle/tottus", days: [], center: "500", bottom: "Fpuntos" }),
    falabella({ name: "Udon", link: "/descuentos/detalle/udon", days: [], end: "2026-11-30T23:00" }),
  ].join(",");
  it("lee el día, la vigencia y la página oficial, sin repetir", () => {
    const found = parseFalabella(html, "palumbo", today);
    expect(found.map((p) => [p.store, p.benefit])).toEqual([
      ["Palumbo", "40% de descuento, los miércoles"],
      ["Palumbo Mallplaza", "40% de descuento, los jueves"],
    ]);
    expect(found[0]).toMatchObject({ bank: "Banco Falabella / CMR", validUntil: "2026-12-31", source: { kind: "banco", url: "https://www.bancofalabella.cl/descuentos/detalle/palumbo", date: today } });
  });
  it("no confunde tiendas, ni cuenta puntos o lo vencido; la hora UTC pasa a la fecha de Chile", () => {
    expect(["Paris", "Tottus", "Udon"].flatMap((s) => parseFalabella(html, s, today))).toEqual([]);
    expect(parseFalabella(html, "Hands & Company", today)[0]).toMatchObject({ store: "Hands & Company", validUntil: "2026-12-31" });
  });
});

it("Itaú: ignora lo comentado en la página", () => {
  const html = `<a href="https://itaubeneficios.cl/belleza-y-salud/farmacias-ahumada/" class="x beneficio__item" alt=""><h2 class="beneficio__item__info-location__title">Farmacias Ahumada</h2><p class="beneficio__item__info-location__details y">Presencial — Online</p><!-- <p class="beneficio__item__info-discount-only__info">%</p>--><p class="beneficio__item__info-discount-only__info"><span>Hasta</span>25%</p></a>`;
  expect(parseItau(html, "Ahumada", today)[0]).toMatchObject({ bank: "Itaú", benefit: "Hasta 25% de descuento", conditions: expect.stringContaining("Presencial y Online") });
});

it("Security: descarta los cupones agotados", () => {
  const card = (name: string, label: string) =>
    `<article  data-history-node-id="1">  <a href="https://personas.bancosecurity.cl/beneficios/x" class="c"><span class="coh-inline-element beneficio-label"> <div>${label}</div> </span><div class="coh-container data-container z" > <div>${name}</div><div class="coh-container description z" > <div>Con tu Tarjeta One.</div></div><i class="las la-calendar-day"></i> Todos los días</div></a></article>`;
  expect(parseSecurity(card("Lipka - Mastercard", "20% dcto."), "lipka", today)[0]).toMatchObject({ store: "Lipka", benefit: "20% de descuento, todos los días", conditions: "Con tu Tarjeta One." });
  expect(parseSecurity(card("AGOTADO Mercado Libre - Mastercard", "CUPONES AGOTADOS"), "Mercado Libre", today)).toEqual([]);
});

describe("Encuentra Tu Descuento", () => {
  const html = `<article class="fila-dcto"><img src="f.jpg" alt=""><img src="l.png" alt="Banco Ripley"><a href="detalle.php?ref=a1" class="bcard-link">Palumbo<span class="visually-hidden">: 40% dcto</span></a><span class="dias-puntos" role="img" aria-label="Lunes a jueves"></span><span class="req ">Online</span><span class="req vence">Vence 05/01</span><a href="detalle.php?ref=b2">Banco Falabella · 40% · días no informados</a></article><footer>Datos actualizados el <b>14 de diciembre de 2026</b></footer>`;
  it("lee los bancos de la tienda, con la fecha en que el sitio los revisó", () => {
    const found = parseEncuentraTuDescuento(html, "Palumbo", today);
    expect(found.map((p) => [p.bank, p.benefit, p.validUntil])).toEqual([
      ["Banco Ripley", "40% de descuento, de lunes a jueves", "2027-01-05"],
      ["Banco Falabella / CMR", "40% de descuento", undefined],
    ]);
    expect(found[0]!.source).toMatchObject({ kind: "sitio-cupones", date: "2026-12-14" });
  });
  it("solo la página del banco cuenta como del banco", () => {
    expect(isBankPage({ url: "https://www.bancofalabella.cl/descuentos/detalle/palumbo" })).toBe(true);
    expect(["https://www.encuentratudescuento.cl/detalle.php?ref=a1", "https://itaubeneficios.cl.otro.com/", undefined].some((url) => isBankPage({ url }))).toBe(false);
  });
  it("la página del banco manda sobre lo que dice este sitio", () => {
    expect(officialFirst(parseEncuentraTuDescuento(html, "Palumbo", today), ["Banco Falabella"]).map((p) => p.bank)).toEqual(["Banco Ripley"]);
  });
});

describe("en qué aplica un descuento", () => {
  it("lo dice con las palabras de la ficha, y si no lo dice no adivina", () => {
    const label = (t: string) => appliesTo(t)?.label;
    expect(label("40% en corte de pelo, brushing, coloración y muchos más servicios. Se puede usar el servicio de lunes a jueves")).toBe("Solo servicios");
    expect(label("20% en corte · 40% alisado Damara · 20% tratamientos marcas (Nashi, Medavita)")).toBe("Solo servicios");
    expect(label("20% en servicios de peluquería y en productos Kerastase")).toBe("Servicios y productos");
    expect(label("25% todos los jueves en medicamentos y vitaminas pagando el total de su boleta")).toBe("Medicamentos y vitaminas");
    expect(label("En medicamentos genéricos. Servicio de enfermería sólo en algunos centros")).toBe("Solo medicamentos genéricos");
    expect(label("En medicamentos y artículos de cuidado personal")).toBe("Medicamentos y cuidado personal");
    expect(label("Obtén un 40% de descuento en tus compras realizadas en Farmacias Ahumada")).toBe("En toda la compra");
    expect(label("20% los lunes, con tu tarjeta de crédito en tienda física y online")).toBeUndefined();
    expect(label("20% de descuento. No incluye servicio de despacho")).toBeUndefined();
  });
  it("lee la ficha, aunque traiga etiquetas escapadas", () => {
    const html = `<details><summary class="x">Letra chica (texto de la fuente oficial)</summary><p>Con tus Tarjetas &lt;p&gt;40% en corte de pelo. Obtén en https://simple.ripley.cl/x?a=1&amp;amp;b=2 hoy&lt;/p&gt;</p></details>`;
    expect(benefitDetail(html, "https://www.encuentratudescuento.cl/detalle.php?ref=a1")).toBe("Con tus Tarjetas 40% en corte de pelo. Obtén en hoy");
    expect(benefitDetail("<p>otra página</p>", "https://www.encuentratudescuento.cl/detalle.php?ref=a1")).toBeUndefined();
  });
  it("quien busca un producto no ve los de servicios como opción", () => {
    const promo = { type: "campana" as const, bank: "Banco Ripley", store: "Palumbo", benefit: "40% de descuento", detail: "40% en corte de pelo", validUntil: "2026-12-31", source: { kind: "sitio-cupones" as const, title: "x", date: today, works: null } };
    const promos = mergePromos([promo], today);
    expect(promos[0]).toMatchObject({ applies: "Solo servicios", servicesOnly: true });
    expect(splitServices(promos, "cera")).toMatchObject({ usable: [], services: [{ bank: "Banco Ripley" }] });
    // Un resumen de la misma ficha no se suma como otro descuento.
    const url = "https://www.bancofalabella.cl/descuentos/detalle/palumbo-mallplaza";
    expect(mergePromos([{ ...promo, source: { ...promo.source, kind: "banco", url } }, { ...promo, detail: undefined, benefit: "20% de Descuento", source: { ...promo.source, url: "https://www.bancofalabella.cl/descuentos/detalle/jueves-de-belleza" } }], today)).toHaveLength(1);
    expect(splitServices(promos, "").usable).toHaveLength(1);
    expect(splitServices(promos, "alisado").usable).toHaveLength(1);
  });
});
