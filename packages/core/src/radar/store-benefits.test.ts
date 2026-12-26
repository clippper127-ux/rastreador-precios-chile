import { describe, expect, it } from "vitest";
import { mergeStoreDays, officialStoreDays, STORE_BENEFITS } from "./store-benefits";
import { bestDay, dayFits, namesStore, type StoreDay } from "./store-days";

const day = (d: Partial<StoreDay>): StoreDay => ({ store: "Tienda", percent: 20, days: [2], seen: "2026-12-25T15:00:00.000Z", ...d });

describe("descuentos por día de páginas oficiales", () => {
  it("la lista está bien escrita", () => {
    for (const b of STORE_BENEFITS) {
      expect(b.percent, b.store).toBeGreaterThan(0);
      expect(b.days.every((d) => d >= 0 && d <= 6), b.store).toBe(true);
      expect(b.url, b.store).toMatch(/^https:\/\//);
      // La etiqueta de los 6 dígitos y su explicación van siempre juntas.
      expect(/dígitos/.test(b.detail ?? ""), b.store).toBe(!!b.sixDigits);
      if (b.until) expect(b.until, b.store).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      if (b.match) expect(() => new RegExp(b.match!), b.store).not.toThrow();
    }
    // Cada fila de la pantalla se identifica por tienda, categoría, medio de pago y días.
    const keys = STORE_BENEFITS.map((b) => `${b.store}|${b.on}|${b.who}|${b.days.join()}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("deja de mostrar los vencidos y los que nadie ha vuelto a revisar", () => {
    const adidas = (today: string) => officialStoreDays(today).some((d) => d.store === "Adidas");
    const bata = (today: string) => officialStoreDays(today).some((d) => d.store === "Bata");
    expect(adidas("2026-12-25")).toBe(true);
    expect(adidas("2027-01-02")).toBe(false);
    expect(bata("2027-01-02")).toBe(true);
    expect(bata("2027-03-01")).toBe(false);
  });

  it("las tiendas de un solo rubro valen para todo lo que venden", () => {
    const whole = (store: string) => officialStoreDays("2026-12-25").filter((d) => d.store === store).map((d) => d.wholeStore);
    expect(whole("Beauty Plus")).toEqual([true]);
    expect(whole("Superzoo")).toEqual([true, true, true]);
    expect(whole("Falabella")).toEqual([undefined]);
  });

  it("si Telegram cuenta el mismo descuento, queda el oficial", () => {
    const official = day({ store: "Mercado Libre", on: "Supermercado", who: "Copec Pay", detail: "Tope $10.000.", official: true });
    const posted = [day({ store: "Mercado Libre", on: "Supermercado", who: "Copec Pay" }), day({ store: "Mercado Libre", on: "Pañales", who: "Copec Pay" })];
    expect(mergeStoreDays([official], posted, "2026-12-25")).toEqual([official, posted[1]]);
    // Uno sin confirmar no tapa al de Telegram.
    expect(mergeStoreDays([{ ...official, unconfirmed: true }], posted, "2026-12-25")).toHaveLength(3);
  });

  it("los de un producto solo salen para ese producto", () => {
    const meat = STORE_BENEFITS.find((b) => b.on === "carnes")!;
    expect(dayFits(meat, "lomo vetado")).toBe(true);
    expect(dayFits(meat, "Lomo liso de vacuno 1 kg")).toBe(true);
    expect(dayFits(meat, "alimento perro sabor carne")).toBe(false);
    expect(dayFits(meat, "notebook")).toBe(false);
  });

  it("reconoce la marca escrita en la búsqueda", () => {
    expect(namesStore("polera Under Armour hombre", "Under Armour")).toBe(true);
    expect(namesStore("cartera victoria's secret", "Victoria's Secret")).toBe(true);
    expect(namesStore("bolso totto", "Totto")).toBe(true);
    expect(namesStore("zapatillas", "Zapatos.cl")).toBe(false);
  });

  it("para un producto elige el de hoy y, si no hay, el mayor", () => {
    const list = [day({ percent: 6, days: [1] }), day({ percent: 20, days: [2] })];
    expect(bestDay(list, "2026-12-28")?.percent).toBe(6); // lunes
    expect(bestDay(list, "2026-12-25")?.percent).toBe(20); // viernes
    expect(bestDay([], "2026-12-25")).toBeUndefined();
  });
});
