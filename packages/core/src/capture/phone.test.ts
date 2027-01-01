import { describe, expect, it } from "vitest";
import { phoneBookmark, readPhonePage } from "./phone";

const hash = (o: object) => `#${encodeURIComponent(JSON.stringify({ v: 1, ...o }))}`;

describe("botón del celular", () => {
  it("el marcador apunta a la app y es JavaScript válido", () => {
    const code = decodeURIComponent(phoneBookmark("https://app.test/x?y=1").slice("javascript:".length));
    expect(code).toContain("'https://app.test/leer#'");
    expect(() => new Function(code)).not.toThrow();
  });
  it("ficha de una tienda: precio anterior y oferta", () => {
    const r = readPhonePage(hash({ u: "https://www.paris.cl/freidora-oster-450111999.html?utm_source=x", h: "Freidora Oster", c: [["$89.990", 1, "", 0], ["$49.990", 0, "", 0]] }));
    expect(r).toMatchObject({ kind: "product", storeName: "Paris", capture: { title: "Freidora Oster", priceNormal: 89990, priceOffer: 49990 } });
  });
  it("farmacia: deja fuera links de otros sitios y precios por comprimido", () => {
    const r = readPhonePage(
      hash({
        u: "https://www.cruzverde.cl/search?query=losartan",
        r: [
          ["https://www.cruzverde.cl/losartan-50-mg-30-comprimidos/123.html", "Losartán 50 mg 30 comprimidos", "", [["$4.990", 0, "", 0], ["$166", 0, "$166 por comprimido", 0]], 0],
          ["https://malo.example/losartan-50-mg-30-comprimidos", "Losartán falso", "", [["$100", 0, "", 0]], 0],
        ],
      }),
    );
    expect(r).toMatchObject({ kind: "pharmacy", id: "cruzverde", results: [{ priceNormal: 4990 }] });
    expect(r?.kind === "pharmacy" && r.results.length).toBe(1);
  });
  it("no acepta direcciones peligrosas ni basura", () => {
    for (const bad of ["#x", "#", hash({ u: "javascript:alert(1)" }), `#${encodeURIComponent("null")}`, `#${encodeURIComponent('{"v":1}')}`]) expect(readPhonePage(bad)).toBeNull();
    expect(readPhonePage(hash({ u: "https://otra-tienda.cl/producto/silla" }))).toEqual({ kind: "site", url: "https://otra-tienda.cl/producto/silla" });
    expect(readPhonePage(hash({ u: "https://www.paris.cl/freidora-oster-450111999.html", h: "X" }))).toEqual({ kind: "empty", name: "Paris" });
  });
});
