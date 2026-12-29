import { describe, expect, it } from "vitest";
import { containsAnyWord } from "./categories";
import { muteOptions, productType } from "./mute";

const labels = (t: string) => muteOptions(t).map((o) => o.label);

describe("qué ofrecer bloquear", () => {
  it("una sandalia de niña ofrece niña, lo infantil, sandalias y calzado", () =>
    expect(labels("Falabella Bubblegummers Sandalia Niña Rosada")).toEqual(["Nada de niña", "Nada infantil (niños, niñas y bebés)", "Nada de sandalia", "Nada de la categoría Calzado"]));
  it("nunca ofrece la marca ni la tienda", () => {
    expect(labels("IMPORTCLICK AUDÍFONOS INALÁMBRICOS BLUETOOTH")).toEqual(["Nada de audífonos", "Nada de la categoría Tecnología"]);
    expect(labels("Paris Lenovo Mochila Notebook B210")).toEqual(["Nada de mochila", "Nada de la categoría Bolsos y accesorios"]);
  });
  it("lo que viene después de «para» es de otro producto", () => {
    expect(productType("Lancetas para cafetera")).toBeUndefined();
    expect(productType("Ventilador para notebook")?.word).toBe("ventilador");
  });
  it("mujer u hombre, pero no si es unisex", () => {
    expect(labels("Zapatillas Hombre New Balance")[0]).toBe("Nada de hombre");
    expect(labels("Zapatillas Unisex Mujer")[0]).toBe("Nada de zapatillas");
  });
  it("un soporte de rodilla no es tecnología", () => expect(labels("Naroo Soporte Para Tendón Rotuliano")).toEqual(["Nada de soporte"]));
  it("un EDP se ofrece como perfume", () => expect(labels("Hamidi Maya EDP 100 ML")[0]).toBe("Nada de perfume"));
  it("sin nada claro no inventa opciones", () => expect(muteOptions("Attimo Corona Forest")).toEqual([]));
  it("cada botón cabe en Telegram y bloquea el aviso del que salió", () => {
    for (const t of ["Sandalia Niña Rosada", "Bodys bebés recién nacido", "Polerón Kids Club", "Correa Distribución Seat", "Vestido bebé niñas", "Zapatillas Mujeres", "Hamidi EDP 100 ML"]) {
      const words = muteOptions(t).flatMap((o) => (o.words ? [o.words] : []));
      expect(words.length).toBeGreaterThan(0);
      for (const w of words) {
        expect(Buffer.byteLength(`nopal:${w.join(",")}`)).toBeLessThanOrEqual(64);
        expect(containsAnyWord(t, w), `${t}: ${w.join()}`).toBeTruthy();
      }
    }
  });
});
