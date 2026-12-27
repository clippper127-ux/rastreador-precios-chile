import { describe, expect, it } from "vitest";
import { dayFits, dayText, nextValid, parseStoreDay, sameStore, storeDays, daysForSearch } from "./store-days";

const at = (d: string) => new Date(`${d}T15:00:00Z`);
const post = (d: string, text: string) => ({ text, links: [], postedAt: at(d) });
const parse = (d: string, text: string) => parseStoreDay(text, [], at(d));

describe("descuentos de tiendas por día", () => {
  it("lee tienda, banco, días y hasta cuándo", () => {
    expect(parse("2026-12-09", "👟 Nike: 30% OFF pagando con Banco de Chile los lunes, miércoles y viernes de diciembre (hasta el 23).")).toMatchObject({
      store: "Nike", percent: 30, who: "Banco de Chile", days: [1, 3, 5], until: "2026-12-23",
    });
    expect(parse("2026-12-09", "👟 Nike: 30% OFF para clientes Entel los martes, jueves y domingos de diciembre (hasta el 24).")).toMatchObject({ store: "Nike", who: "clientes Entel", days: [2, 4, 0] });
    expect(parse("2026-12-09", "ADIDAS 30% OFF Adicional con Banco de Chile (Miércoles a Viernes)")).toMatchObject({ store: "Adidas", days: [3, 4, 5], until: "2026-12-11" });
    expect(parse("2026-12-13", "Fashion’s Park: 42% de dcto con ROPEROONSALE hasta el domingo 🙌🏼")).toMatchObject({ store: "Fashion’s Park", percent: 42, code: "ROPEROONSALE", days: [], until: "2026-12-13" });
  });

  it("reconoce campañas semanales que no nombran la tienda", () => {
    expect(parse("2026-12-22", "Martes de Pañales con 20% OFF pagando con COPEC PAY")).toMatchObject({ store: "Mercado Libre", on: "Pañales", who: "Copec Pay", days: [2] });
    expect(parse("2026-12-24", "¡Todos los Jueves! Hasta 40% OFF Suplementos + Cupón 20% Adicional")).toMatchObject({ store: "Falabella", percent: 40, upTo: true, on: "Suplementos", days: [4] });
    expect(parse("2026-12-24", "¡Todos los Jueves! Hasta 40% OFF Suplementos + Cupón 20% Adicional")).not.toHaveProperty("until");
  });

  it.each([
    "¿Alguien sabe si Paris tiene 20% los martes con Ripley?",
    "¡CUPONES PARA HOY VIERNES! 📢 💄 10% off en Mercado Libre",
    "🅱️ BRank Paris Anaya Libro Blanca Y Viernes $13.970 $2.800 (80%) PRODUCTO",
    "40% de Descuento en Gasco con SCOTIA sin Tope. ¡Todos los Viernes!",
    "El viernes funcionaba, desde ayer sabado dejó de funcionar en el 90% de las cosas xd",
    "Falabella: 30% en todo el sitio",
  ])("descarta «%s»", (t) => expect(parse("2026-12-22", t)).toBeUndefined());

  it("uno que se publica varias semanas el mismo día se muestra como repetido", () => {
    const hoy = (d: string) => post(d, "Hoy Martes 20% OFF en Supermercado con COPEC PAY");
    const [d, ...rest] = storeDays([hoy("2026-12-01"), hoy("2026-12-15"), hoy("2026-12-22")], "2026-12-25");
    expect(rest).toEqual([]);
    expect(d).toMatchObject({ store: "Mercado Libre", on: "Supermercado", days: [2], weeks: 3 });
    expect(d!.until).toBeUndefined();
    expect(nextValid(d!, "2026-12-25")).toBe("2026-12-29");
    // Una sola vez: valía ese día y ya pasó. Y si dejaron de publicarlo, tampoco.
    expect(storeDays([hoy("2026-12-22")], "2026-12-25")).toEqual([]);
    expect(storeDays([hoy("2026-12-01"), hoy("2026-12-08")], "2026-12-25")).toEqual([]);
  });

  it("junta las variantes del mismo descuento y quita los vencidos", () => {
    const list = storeDays(
      [
        post("2026-12-09", "30% Descuento en Categoría Mascotas (Miércoles 9 de Diciembre)"),
        post("2026-12-16", "DESCUENTO SECCION MASCOTA | TODOS LOS MIERCOLES Cupones: 30% desc: MELISCT4DICPAD"),
        post("2026-12-23", "SCOTIA 30% de Descuento en Mascotas (Miércoles 23 de Diciembre)"),
        post("2026-12-09", "👟 Nike: 30% OFF pagando con Banco de Chile los lunes de diciembre (hasta el 23)."),
      ],
      "2026-12-25",
    );
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ store: "Mercado Libre", on: "Mascotas", who: "Scotiabank", days: [3] });
    expect(list[0]!.code).toBeUndefined();
  });

  it("solo sirve para su categoría, y se explica en palabras", () => {
    expect(dayFits({ on: "Mascotas" }, "arena sanitaria gato")).toBe(true);
    expect(dayFits({ on: "Mascotas" }, "cera loreal")).toBe(false);
    expect(dayFits({}, "cera loreal")).toBe(true);
    expect(dayText({ days: [2] })).toBe("Todos los martes");
    expect(dayText({ days: [3, 6] })).toBe("Todos los miércoles y sábados");
    expect(dayText({ days: [3, 4, 5] })).toBe("De miércoles a viernes");
    expect(dayText({ days: [3, 4, 5], until: "2026-12-31" })).toBe("De miércoles a viernes, hasta el 31/12");
    expect(dayText({ days: [1, 3, 5], until: "2026-12-23" })).toBe("Lunes, miércoles y viernes, hasta el 23/12");
    expect(dayText({ days: [], until: "2026-12-27" })).toBe("Todos los días hasta el 27/12");
    expect(sameStore("Falabella", "falabella.com")).toBe(true);
  });
});

describe("daysForSearch", () => {
  const seen = "2026-12-25";
  const days = [
    { store: "Beauty Plus", percent: 40, days: [3], on: "Belleza", seen },
    { store: "Falabella", percent: 20, days: [2], on: "Belleza", seen },
    { store: "Falabella", percent: 20, days: [2], on: "Mascotas", seen },
    { store: "Pichara", percent: 20, days: [4], on: "Belleza", seen },
  ];
  const titles = ["Cera L'Oréal Tecni Art belleza 150 ml"];
  const names = (query: string, stores: string[]) => daysForSearch(days, query, titles, stores).map((d) => `${d.store} ${d.on}`);
  it("solo tiendas donde apareció el producto, y solo lo que le sirve", () => {
    expect(names("cera loreal tecni art belleza", ["Mercado Libre", "Falabella"])).toEqual(["Falabella Belleza"]);
    expect(names("cera loreal tecni art belleza", ["Mercado Libre"])).toEqual([]);
  });
  it("también la tienda que la búsqueda nombra", () => {
    expect(names("belleza pichara", [])).toEqual(["Pichara Belleza"]);
  });
});
