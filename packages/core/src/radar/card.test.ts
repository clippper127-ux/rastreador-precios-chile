import { describe, expect, it } from "vitest";
import { analyzeDealText, dealCard, titleFromUrl } from "./index";

const FALABELLA = "https://www.falabella.com/falabella-cl/product/125364026/Sony-Control-Inalambrico-DualSense%E2%84%A2-White-PS5/125364027";

describe("analyzeDealText", () => {
  it("no lee % ni precios dentro de los links", () => {
    const a = analyzeDealText(FALABELLA);
    expect(a.discountPct).toBeUndefined();
    expect(a.prices).toEqual([]);
  });

  it("los decimales no se leen como otro porcentaje", () => {
    expect(analyzeDealText("$16.490 -> $15.195 -> $6.440 (60.95%)").discountPct).toBe(61);
    expect(analyzeDealText("$28.990 -> $9.990 (65,54%)").discountPct).toBe(66);
    expect(analyzeDealText("80% OFF (67% Real)").discountPct).toBe(67);
    expect(analyzeDealText("Dscto. 91%").discountPct).toBe(91);
  });
});

describe("dealCard", () => {
  it("formato de bot con ranking, tienda y cadena de precios", () => {
    const c = dealCard({
      text: "✅ CRank 💥 Mercado Libre Genérica Organizador De Cubiertos Extensible. 🔎 | 🦈 \nVendedor Disparo\n\n$16.490 -> $15.195 -> $6.440 (60.95%)  \nPRODUCTO (1)\n\nPrecio histórico 📉\n26/11/2026 $15.195",
      store: "Mercado Libre",
    });
    expect(c).toEqual({ title: "Genérica Organizador De Cubiertos Extensible", before: 16490, now: 6440, pct: 61 });
  });

  it("título en la segunda línea cuando la primera es solo la tienda y el descuento", () => {
    const c = dealCard({
      text: "🤖 🐰#Sodimac ✨💰 Dscto. 91%\nBLUMENAU Aplique Pared Flip II Negro 3 aletas 1 luz G9 | 🔍\n\n$14.006 ->  $1.145 (91%)\n\nHistorial 📊\n$20.008 - 23/11/2026",
    });
    expect(c.title).toBe("BLUMENAU Aplique Pared Flip II Negro 3 aletas 1 luz G9");
    expect(c).toMatchObject({ before: 14006, now: 1145, pct: 92 });
  });

  it("solo el link: nombre desde la URL y sin precio inventado", () => {
    const c = dealCard({ text: FALABELLA, links: [FALABELLA], store: "Falabella" });
    expect(c.title).toBe("Sony Control Inalambrico DualSense White PS5");
    expect(c.now).toBeUndefined();
    expect(c.pct).toBeUndefined();
  });

  it("la vista previa del link manda, sin el nombre de la tienda", () => {
    expect(dealCard({ text: "miren", previewTitle: "Control DualSense Blanco | Falabella.com" }).title).toBe("Control DualSense Blanco");
  });

  it("un solo precio es el actual", () => {
    const c = dealCard({ text: "Consola Playstation 5 Digital Slim + Juego Astro Bot\nPagando con BCI queda en $649.990\n\nhttps://meli.la/1oKuN8L" });
    expect(c).toEqual({ title: "Consola Playstation 5 Digital Slim + Juego Astro Bot", now: 649990 });
  });

  it("Mercado Libre: limpia el código MLC y el sufijo", () => {
    expect(titleFromUrl("https://articulo.mercadolibre.cl/MLC-1234567890-zapatillas-nike-air-max-90-_JM")).toBe("Zapatillas nike air max 90");
  });
});
