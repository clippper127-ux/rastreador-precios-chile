import { describe, expect, it } from "vitest";
import { analyzeDealText, dealCard, priceHistory, titleFromUrl } from "./index";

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
  it("oferta leída de una foto: el nombre es el producto, no la marca '📷 Leído de la imagen' (caso real)", () => {
    const text = "https://meli.la/2CYeUZs\n\n📷 Leído de la imagen:\nZapatilla Hombre Brooklyn Ls Negro/café Vans\nTienda: Mercado Libre\n$64.990 -> $25.990 (60%)";
    expect(dealCard({ text })).toMatchObject({ title: "Zapatilla Hombre Brooklyn Ls Negro/café Vans", now: 25990, before: 64990 });
  });

  it("quita también la etiqueta SRank del canal", () => {
    expect(dealCard({ text: "🔥 SRank 💥 Construmart Rehau Tapacanto Pvc Nogal 22 X 0,40 Mm\n$2.540 -> $250 (90%)" }).title).toMatch(/^Construmart Rehau/);
  });

  it("formato de bot con ranking, tienda y cadena de precios", () => {
    const c = dealCard({
      text: "✅ CRank 💥 Mercado Libre Genérica Organizador De Cubiertos Extensible. 🔎 | 🦈 \nVendedor Disparo\n\n$16.490 -> $15.195 -> $6.440 (60.95%)  \nPRODUCTO (1)\n\nPrecio histórico 📉\n26/11/2026 $15.195",
      store: "Mercado Libre",
    });
    expect(c).toMatchObject({ title: "Genérica Organizador De Cubiertos Extensible", before: 16490, now: 6440, pct: 61 });
    expect(c.history?.[0]?.price).toBe(15195);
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

  it("historial del bot: fechas y precios, y no se confunden con el precio de hoy", () => {
    const now = new Date("2026-12-01T12:00:00");
    const text = "✅ CRank 💥 Mercado Libre Molde De Silicona Para Muffin. 🔎 | 🦈\n\n$2.990 -> $1.139 (61.91%)\nPRODUCTO (1)\n\nPrecio histórico 📉\n26/11/2026 $1.196\n10/09/2026 $2.990\n04/09/2025 $2.840";
    expect(priceHistory(text, now)).toEqual([
      { date: "26/11", price: 1196 },
      { date: "10/09", price: 2990 },
      { date: "04/09/25", price: 2840 },
    ]);
    expect(dealCard({ text })).toMatchObject({ now: 1139, before: 2990 });
    // Formato bunnymoney: "$20.008 - 23/11/2026"
    expect(priceHistory("Dscto\n$14.006 -> $1.145\n\nHistorial 📊\n$20.008 - 23/11/2026\n$14.006 - 10/10/2026\n\nVER PRODUCTO 👀", now)).toEqual([
      { date: "23/11", price: 20008 },
      { date: "10/10", price: 14006 },
    ]);
    expect(priceHistory("sin historial aquí $1.990")).toEqual([]);
  });

  it("Mercado Libre: limpia el código MLC y el sufijo", () => {
    expect(titleFromUrl("https://articulo.mercadolibre.cl/MLC-1234567890-zapatillas-nike-air-max-90-_JM")).toBe("Zapatillas nike air max 90");
  });
});
