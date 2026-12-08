import { describe, expect, it } from "vitest";
import { dealCard, hotScore, HOT_LEVELS } from "./index";
import { analyzeDealText } from "./index";
import { imageDealText, parseImageDeal } from "./image";

describe("ofertas leídas de una imagen", () => {
  it("arma el texto que entiende el radar", () => {
    const d = parseImageDeal({ oferta: true, producto: "Audífonos WH-1000XM5", marca: "Sony", tienda: "Falabella", precio_ahora: "249.990", precio_antes: 399990, descuento: null, cupon: null })!;
    const text = imageDealText(d);
    expect(text).toContain("Sony Audífonos WH-1000XM5");
    const a = analyzeDealText(`https://creators.falabella.com/-4T8i\n\n${text}`);
    expect(a.prices).toEqual(expect.arrayContaining([399990, 249990]));
    expect(a.discountPct).toBe(38);
    expect(dealCard({ text: `https://creators.falabella.com/-4T8i\n\n${text}` })).toMatchObject({ now: 249990, before: 399990 });
  });

  it("descarta lo que no es oferta o no trae precio", () => {
    expect(parseImageDeal({ oferta: false, producto: "Sorteo" })).toBeNull();
    expect(parseImageDeal({ oferta: true, producto: "Polera", precio_ahora: null })).toBeNull();
    expect(parseImageDeal("no json")).toBeNull();
  });

  it("el % sale de los precios, no del que lee la IA (caso real Tramontina)", () => {
    expect(parseImageDeal({ oferta: true, producto: "Set 3 Sartenes", precio_ahora: 14990, precio_antes: 15990, descuento: 63 })).toMatchObject({ pct: 6 });
    expect(parseImageDeal({ oferta: true, producto: "Taza", precio_ahora: 5990, precio_antes: null, descuento: "30%" })).toMatchObject({ pct: 30 });
  });

  it("'antes' menor o igual que 'ahora' no es un antes", () => {
    expect(parseImageDeal({ oferta: true, producto: "Taza", precio_ahora: 5990, precio_antes: 4990 })).toMatchObject({ before: undefined });
  });

  it("una imagen sin historial no alcanza sola para oferta destacada (regla contra precios inflados)", () => {
    const text = imageDealText(parseImageDeal({ oferta: true, producto: "Smartwatch Amoled", precio_ahora: 112541, precio_antes: 413898 })!);
    expect(hotScore({ ...analyzeDealText(text), text, hasLink: true }).score).toBeLessThan(HOT_LEVELS[2].minScore);
  });
});
