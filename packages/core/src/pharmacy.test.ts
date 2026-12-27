import { describe, expect, it } from "vitest";
import { activeFrom, compareMedicines, offersFromPage, parsePharmacyShopify, parsePharmacyVtex, perUnitLabel, splitBySize, pharmacyPrices, readMedicine, VISIT_PHARMACIES, visitPharmacyForUrl, type MedicineOffer } from "./pharmacy";

const o = (title: string, priceNormal: number, extra: Partial<MedicineOffer> = {}): MedicineOffer => ({ storeId: "x", url: `https://x.cl/${encodeURIComponent(title)}`, title, priceNormal, stockStatus: "in_stock", ...extra });
const cmp = (q: string, ...lists: MedicineOffer[][]) => compareMedicines(q, lists.map((offers, i) => ({ store: `Farmacia ${i + 1}`, offers })));

describe("leer dosis, formato y cantidad", () => {
  it.each([
    ["Losartán Potásico 50 mg x 30 Comprimidos Recubiertos", "50 mg", "comprimido", 30],
    ["Tapsin paracetamol 500 mg 24 comprimidos", "500 mg", "comprimido", 24],
    ["Eutirox Levotiroxina 100 mcg 50 comp.", "100 mcg", "comprimido", 50],
    ["Levotiroxina 0,1 mg 50 Comprimidos", "100 mcg", "comprimido", 50],
    ["Amoxicilina/Ácido Clavulánico 875/125 mg 14 Comprimidos", "125 mg + 875 mg", "comprimido", 14],
    ["Paracetamol 1 g 16 comprimidos", "1.000 mg", "comprimido", 16],
    ["Paracetamol Solución Oral 100 mg/mL x 15 mL", "100 mg/ml", "jarabe", 15],
    ["Ibuprofeno Suspensión 200 mg/5 ml 120 ml", "40 mg/ml", "jarabe", 120],
    ["Omeprazol 20mg 60 cápsulas", "20 mg", "cápsula", 60],
    ["Nistaglos x 30 g Crema Tópica", undefined, "crema", 30],
    ["Betametasona 0,05% Crema 15 g", "0,05 %", "crema", 15],
  ])("«%s»", (t, dose, form, amount) => expect(readMedicine(t)).toMatchObject({ dose, form, amount }));
  it("variantes que no son lo mismo", () => {
    expect(readMedicine("Metformina 1000 mg XR 30 comprimidos").variants).toEqual(["liberación prolongada"]);
    expect(readMedicine("Losartan D 50 mg 30 comprimidos").variants).toEqual(["compuesto"]);
    expect(readMedicine("Paracetamol 80 mg infantil masticable 20 comprimidos").variants).toEqual(["masticable", "pediátrico"]);
  });
});

describe("comparar", () => {
  it("ordena por precio de cada comprimido, no por el de la caja", () => {
    const r = cmp("losartan 50 mg", [o("Losartan 50 mg 30 comprimidos", 3000)], [o("Losartán Potásico 50 mg x 60 Comprimidos", 4800)]);
    expect(r.groups).toHaveLength(1);
    expect(r.groups[0]!.rows.map((x) => [x.price, x.perUnit])).toEqual([[4800, 80], [3000, 100]]);
    expect(perUnitLabel(r.groups[0]!.rows[0]!)).toBe("$80 por comprimido");
  });
  it("compara cajas del mismo tamaño y deja aparte las demás, sin perder farmacias", () => {
    const store = (name: string, ...offers: MedicineOffer[]) => ({ store: name, offers });
    const g = compareMedicines("paracetamol", [
      store("A", o("Paracetamol 500 mg 16 comprimidos", 338), o("Paracetamol 500 mg 100 comprimidos", 1000)),
      store("B", o("Paracetamol 500 mg 24 comprimidos", 999)),
      store("C", o("Paracetamol 500 mg 16 comprimidos", 756)),
    ]).groups[0]!;
    const s = splitBySize(g.rows);
    expect(s.size).toBe("16 comprimidos");
    expect(s.main.map((r) => [r.store, r.price])).toEqual([["A", 338], ["C", 756]]);
    expect(s.others.map((r) => r.store)).toEqual(["B"]);
    expect(s.better?.price).toBe(1000);
    expect(s.rest).toHaveLength(1);
  });
  it("nunca junta otra dosis, otro formato, liberación prolongada ni combinaciones", () => {
    const r = cmp("losartan", [
      o("Losartan 50 mg 30 comprimidos", 3000),
      o("Losartan 100 mg 30 comprimidos", 3000),
      o("Losartan Hidroclorotiazida 50 mg 30 comprimidos", 3000),
      o("Losartan 50/12,5 mg 30 comprimidos", 3000),
      o("Losartan 50 mg 30 capsulas", 3000),
      o("Losartan 50 mg liberación prolongada 30 comprimidos", 3000),
      o("Losartan Forte 50 mg 30 comprimidos", 3000),
    ]);
    expect(r.groups).toHaveLength(7);
  });
  it("si pides una dosis, solo esa; lo agotado y lo que no es, fuera", () => {
    const r = cmp("eutirox 100 mcg", [o("Eutirox 100 mcg 50 comprimidos", 9000), o("Eutirox 50 mcg 50 comprimidos", 8000), o("Eutirox 100 mcg 100 comprimidos", 1, { stockStatus: "out_of_stock" }), o("Vitamina C 100 mg 30 comprimidos", 2000)]);
    expect(r.groups.flatMap((g) => g.rows.map((x) => x.price))).toEqual([9000]);
  });
  it("marca y genérico juntos solo si la farmacia dice que es el mismo principio activo", () => {
    const r = cmp("levotiroxina 100 mcg", [o("Eutirox 100 mcg 50 comprimidos", 9000, { active: "Levotiroxina sódica" }), o("Otra Cosa 100 mcg 50 comprimidos", 1000)], [o("Levotiroxina 100 mcg 50 comprimidos", 6000)]);
    expect(r.groups).toHaveLength(1);
    expect(r.groups[0]!.rows.map((x) => x.price)).toEqual([6000, 9000]);
    expect(r.active).toBe("levotiroxina");
  });
  it("un nombre parecido no es el mismo remedio", () => {
    const r = cmp("omeprazol 20 mg", [o("Omeprazol 20 mg 30 capsulas", 990), o("Esomeprazol 20 mg 30 capsulas", 500)]);
    expect(r.groups.flatMap((g) => g.rows.map((x) => x.price))).toEqual([990]);
    expect(cmp("citalopram", [o("Escitalopram 10 mg 30 comprimidos", 500)]).groups).toEqual([]);
  });
  it("«sin cafeína» no es «con cafeína»; con recubrimiento entérico va aparte", () => {
    const r = cmp("paracetamol 500 mg", [o("Tapsin Puro Sin Cafeina Paracetamol 500 mg x 16 Comprimidos", 970), o("Paracetamol 500 mg 16 comprimidos", 480), o("Paracetamol Cafeina 500 mg 16 comprimidos", 700)]);
    expect(r.groups.map((g) => g.rows.map((x) => x.price))).toEqual([[480, 970], [700]]);
    expect(cmp("aspirina", [o("Aspirina 100 mg 30 comprimidos", 1000), o("Aspirina 100 mg 30 comprimidos con recubrimiento entérico", 1000)]).groups).toHaveLength(2);
  });
  it("combinación pedida por su dosis mayor", () => {
    const r = cmp("amoxicilina clavulanico 875 mg", [o("Amoxicilina Ácido Clavulánico 875/125 mg 14 comprimidos", 5000), o("Amoxicilina 875 mg 14 comprimidos", 2000)]);
    expect(r.groups.flatMap((g) => g.rows.map((x) => x.price))).toEqual([5000]);
    expect(cmp("losartan 50 mg", [o("Losartan 50/12,5 mg 30 comprimidos", 3000)]).groups).toEqual([]);
  });
  it("duplicados de la misma farmacia: el precio más alto; suscripciones fuera", () => {
    const r = cmp("losartan 50 mg", [o("Losartan 50 mg x 30 comprimidos.", 891), o("Losartan 50 mg x 30 comprimidos", 980, { url: "https://x.cl/b" }), o("Losartan 50 mg x 30 comprimidos susc-1 de 4 meses", 700)]);
    expect(r.groups[0]!.rows.map((x) => x.price)).toEqual([980]);
  });
  it("sin dosis, formato o cantidad se muestra aparte", () => {
    const r = cmp("losartan", [o("Losartan comprimidos", 3000), o("Losartan 50 mg comprimidos", 2000)]);
    expect(r.groups).toEqual([]);
    expect(r.loose.map((x) => x.price)).toEqual([2000, 3000]);
  });
  it("una búsqueda vacía o solo de números no trae nada", () => {
    expect(cmp("50 mg", [o("Losartan 50 mg 30 comprimidos", 3000)]).groups).toEqual([]);
  });
});

describe("formatos de las farmacias", () => {
  it("Shopify, con principio activo", () => {
    const json = JSON.stringify({ resources: { results: { products: [{ title: "Paracetamol 500 mg 16 Comprimidos", handle: "para-500", price: "990.00", compare_at_price_max: "1290.00", available: true, image: "https://cdn/x.jpg", vendor: "Mintlab", body: "<p>Principio Activo: <strong>Paracetamol</strong><br><span>Registro ISP F-4001/20</span></p>" }] } } });
    expect(parsePharmacyShopify(json, "web:x", "https://x.cl")).toEqual([expect.objectContaining({ title: "Paracetamol 500 mg 16 Comprimidos", priceNormal: 1290, priceOffer: 990, active: "Paracetamol", url: "https://x.cl/products/para-500" })]);
  });
  it("VTEX", () => {
    const json = JSON.stringify([{ productName: "Losartan 50 mg 30 comprimidos", brand: "SIMI", link: "https://www.drsimi.cl/losartan/p", "Principio Activo": ["Losartan"], items: [{ images: [{ imageUrl: "https://i/x.jpg" }], sellers: [{ commertialOffer: { Price: 2500, ListPrice: 2500, AvailableQuantity: 0 } }] }] }]);
    expect(parsePharmacyVtex(json, "web:drsimi.cl")).toEqual([expect.objectContaining({ priceNormal: 2500, priceOffer: undefined, stockStatus: "out_of_stock", active: "Losartan" })]);
  });
  it("principio activo", () => {
    expect(activeFrom("<b>Principio activo</b>: Levotiroxina sódica Presentación: caja")).toBe("Levotiroxina sódica");
    expect(activeFrom("sin datos")).toBeUndefined();
  });
});

describe("farmacias que abre la persona", () => {
  it("el precio por comprimido no es el precio, y el de club va aparte", () => {
    const c = (value: number, label: string, crossed = false) => ({ value, label, crossed, cardHint: false });
    expect(pharmacyPrices([c(2799, "Precio farmacia $2.799", true), c(2463, "Precio internet $2.463"), c(1990, "Club Cruz Verde $1.990"), c(870, "$870 por comprimido")])).toEqual({ priceNormal: 2799, priceOffer: 2463, priceCard: 1990 });
    expect(pharmacyPrices([{ ...c(2463, "Precio internet $2.463"), cardHint: true }])).toMatchObject({ priceNormal: 2463 });
    expect(pharmacyPrices([c(36999, "$36.999"), c(1233, "$1.233")])).toEqual({ priceNormal: 36999, priceOffer: undefined, priceCard: undefined });
  });
  it("solo acepta fichas de esa farmacia que nombren el remedio", () => {
    const r = (url: string, title: string) => ({ url, title, priceNormal: 2799, stockStatus: "in_stock" });
    const got = offersFromPage("salcobrand", "losartan 50 mg", [
      r("https://salcobrand.cl/products/losartan-b-50mg-30-comprimidos", "Losartán (B) 50mg 30 Comprimidos"),
      r("https://salcobrand.cl/products/shampoo-x-y", "Shampoo 400 ml"),
      r("https://otro.cl/products/losartan-b-50mg", "Losartan 50 mg 30 comprimidos"),
      { url: "javascript:alert(1)", title: "Losartan" },
    ]);
    expect(got.map((x) => x.title)).toEqual(["Losartán (B) 50mg 30 Comprimidos"]);
    expect(offersFromPage("otra", "losartan", [])).toEqual([]);
  });
  it("dominios exactos y búsqueda marcada para la extensión", () => {
    expect(visitPharmacyForUrl("https://www.cruzverde.cl/search?query=x")?.id).toBe("cruzverde");
    expect(visitPharmacyForUrl("https://cruzverde.cl.evil.com/")).toBeUndefined();
    const simi = VISIT_PHARMACIES.find((p) => p.id === "drsimi")!;
    expect(simi.openUrl("losartan 50 mg")).toBe("https://www.drsimi.cl/losartan%2050%20mg?_q=losartan%2050%20mg&map=ft#rq=losartan%2050%20mg");
    expect(offersFromPage("drsimi", "losartan 50 mg", [{ url: "https://drsimi.cl/losartan-potasico-50-mg-30-comprimidos-recubiertos/p", title: "Losartán potásico 50 mg 30 comprimidos recubiertos", priceNormal: 1560, stockStatus: "in_stock" }])).toMatchObject([{ url: "https://www.drsimi.cl/losartan-potasico-50-mg-30-comprimidos-recubiertos/p", priceNormal: 1560 }]);
    expect(VISIT_PHARMACIES.every((p) => p.openUrl("losartan 50 mg").endsWith("#rq=losartan%2050%20mg"))).toBe(true);
  });
});
