import { describe, expect, it } from "vitest";
import { bannerImages, bannerWhen, fonasaFor, isPharmacyTip, messageSnippet, parseBanner, parseFonasa } from "./pharmacy-finds";

const HTML = `<script>var FON_DATA={best:[[1,"Acotol 28 Comprimidos","DIENOGEST","X",13754,72253,23075]],cat:[["CORODIN 50MG. CAJA 30 COMP.","LOSARTAN POTASICO","LAFI",19246,28998,29699],["COZAAR 50MG. CAJA 30 COMP.","LOSARTAN POTASICO","ORGANON",14689,12911,35649],["CORODIN 100MG. CAJA 30 COMP.","LOSARTAN POTASICO","LAFI",18667,41552,0],["ROTO","","",0,1,0]]};</script>`;

describe("precios Fonasa", () => {
  const rows = parseFonasa(HTML);
  it("lee la lista completa y descarta filas sin precio", () => expect(rows).toHaveLength(3));
  it("busca por principio activo y respeta la dosis", () => {
    expect(fonasaFor(rows, "losartán 50 mg")).toEqual([
      { title: "COZAAR 50MG. CAJA 30 COMP.", price: 14689, before: 35649, url: "https://www.farmaciasahumada.cl/12911.html" },
      { title: "CORODIN 50MG. CAJA 30 COMP.", price: 19246, before: 29699, url: "https://www.farmaciasahumada.cl/28998.html" },
    ]);
    expect(fonasaFor(rows, "losartan 100 mg")[0]).not.toHaveProperty("before");
    expect(fonasaFor(rows, "omeprazol")).toEqual([]);
  });
  it("si la página cambia, queda vacía", () => {
    expect(parseFonasa("<html></html>")).toEqual([]);
    expect(parseFonasa("cat:[[roto]]")).toEqual([]);
  });
});

describe("banners de Ahumada", () => {
  it("una imagen por anuncio, solo del sitio", () => {
    const html = `<img src="/x/css/rutpay-farmacias-ahumada.jpg"><img src="https://www.farmaciasahumada.cl/dw/a/banner-home/RutPay_homeD.jpg?sw=1"><img src="https://www.farmaciasahumada.cl/dw/b/banner-home/RutPay_HomeM781x829.jpg?sw=1"><img src="https://otro.cl/banner-home/Mobile.jpg"><img src="/x/logo.png">`;
    expect(bannerImages(html)).toEqual(["https://www.farmaciasahumada.cl/dw/b/banner-home/RutPay_HomeM781x829.jpg", "https://www.farmaciasahumada.cl/x/css/rutpay-farmacias-ahumada.jpg"]);
  });
  it("valida lo que leyó la IA", () => {
    const one = { con: "Rutpay", porcentaje: 40, dias: [], desde: "2026-12-24", hasta: "2026-12-25", sobre: "Medicamentos y Vitaminas", medicamentos: true, donde: null };
    expect(parseBanner({ descuentos: [one] }, "2026-12-25")).toEqual([{ who: "Rutpay", percent: 40, days: [], from: "2026-12-24", until: "2026-12-25", on: "Medicamentos y Vitaminas" }]);
    expect(parseBanner({ descuentos: [{ ...one, medicamentos: false }] }, "2026-12-25")).toEqual([]);
    expect(parseBanner({ descuentos: [{ ...one, hasta: "2024-12-25" }] }, "2026-12-25")).toEqual([]);
    expect(parseBanner({ descuentos: [{ ...one, desde: null, hasta: null, dias: ["Miércoles", "x"] }] }, "2026-12-25")[0]!.days).toEqual([3]);
    expect(parseBanner("nada", "2026-12-25")).toEqual([]);
  });
  it("cuándo vale", () => {
    const b = { days: [], on: "Medicamentos" };
    expect(bannerWhen({ ...b, from: "2026-12-24", until: "2026-12-25" }, "2026-12-25")).toBe("today");
    expect(bannerWhen({ ...b, from: "2026-12-24", until: "2026-12-25" }, "2026-12-26")).toBeUndefined();
    expect(bannerWhen({ ...b, days: [5] }, "2026-12-25")).toBe("today");
    expect(bannerWhen({ ...b, days: [5] }, "2026-12-26")).toBe("soon");
  });
});

describe("Telegram", () => {
  it("comentarios de descuentos en farmacias, sin preguntas ni productos sueltos", () => {
    expect(isPharmacyTip("5mil con la tarjeta salcobrand")).toBe(true);
    expect(isPharmacyTip("40% en Ahumada pagando con Rutpay")).toBe(true);
    expect(isPharmacyTip("alguien sabe si hay algun cupon en la cruz verde?")).toBe(false);
    expect(isPharmacyTip("#Ahumada Dscto. 50% Pack Labial $9.990 -> $4.995 (50%)")).toBe(false);
    expect(isPharmacyTip("20% en zapatillas")).toBe(false);
  });
  it("resumen sin historial ni links", () => {
    expect(messageSnippet("🚨 ARank 💥 Farmacias Ahumada\nOdatron Odt 8 Mg 10 Comprimidos. 🔎 | 🦈\n$81.667 -> $10.556 (87,07%)\nPRODUCTO\nPrecio histórico 📉\n24/12/2026 $81.667")).toBe("Farmacias Ahumada Odatron Odt 8 Mg 10 Comprimidos. | $81.667 -> $10.556 (87,07%)");
  });
});
