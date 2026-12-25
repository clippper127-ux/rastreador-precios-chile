import { describe, expect, it } from "vitest";
import { medicineNames, splitMedicineName, suggestMedicines } from "./medicine-suggest";

const names = medicineNames([
  "Losartan Potasico CENABAST 50 mg 30 Comprimidos recubiertos",
  "Losartán (B) 50mg x 30 Comprimidos",
  "losartan 100 mg 30 comprimidos",
  "Omeprazol (B) 20mg 60 Cápsulas",
  "Alexia Forte Fexofenadina 180 mg 30 Comprimidos",
  "Alexia Fexofenadina 120 mg 30 Comprimidos",
  "Alexia Fexofenadina 30 mg/5 ml Suspensión 150 ml",
  "Kitadol (B) Paracetamol 500mg 24 Comprimidos",
].map((title) => ({ title, exact: true })));
const texts = (q: string) => suggestMedicines(names, q).map((s) => s.text);

describe("nombre corto de un remedio", () => {
  it("marca sin principio activo, genérico sin la sal", () => {
    expect(splitMedicineName("Alexia Forte Fexofenadina 180 mg 30 Comprimidos")).toEqual({ name: "Alexia Forte", dose: "180 mg" });
    expect(splitMedicineName("Losartan Potasico CENABAST 50 mg 30 Comprimidos")).toEqual({ name: "Losartan", dose: "50 mg" });
    expect(splitMedicineName("Kitadol (B) Paracetamol 1.5 mg")).toEqual({ name: "Kitadol", dose: "1,5 mg" });
    expect(splitMedicineName("Alexia Fexofenadina 30 mg/5 ml Suspensión")).toEqual({ name: "Alexia" });
    expect(splitMedicineName("30 comprimidos")).toBeUndefined();
    expect(splitMedicineName("Ácido Valproico 250 mg 50 Cápsulas")).toEqual({ name: "Ácido Valproico", dose: "250 mg" });
    expect(splitMedicineName("Tapsin Puro Sin Cafeína 500 mg")).toEqual({ name: "Tapsin Puro", dose: "500 mg" });
    expect(splitMedicineName("Vitamina C 1.000 mg 30 Comprimidos")).toEqual({ name: "Vitamina C", dose: "1000 mg" });
  });
  it("la dosis de una dirección web no se sugiere: perdió la coma", () => {
    expect(medicineNames([{ title: "clonazepam 05 mg 30 comprimidos", exact: false }, { title: "Clonazepam 0,5 mg 30 Comprimidos", exact: true }])).toEqual([{ name: "Clonazepam", doses: ["0,5 mg"] }]);
  });
});

describe("sugerencias", () => {
  it("al comenzar a escribir", () => {
    expect(texts("alex")).toEqual(["Alexia", "Alexia 120 mg", "Alexia Forte", "Alexia Forte 180 mg"]);
    expect(texts("losar")).toEqual(["Losartán", "Losartán 50 mg", "Losartán 100 mg"]);
    expect(texts("l")).toEqual([]);
  });
  it("filtra por la dosis escrita", () => {
    expect(texts("losartan 1")).toEqual(["Losartán 100 mg"]);
    expect(texts("losartán 50 mg")).toEqual(["Losartán 50 mg"]);
  });
  it("con faltas de ortografía", () => {
    expect(suggestMedicines(names, "omeprasol")[0]).toEqual({ text: "Omeprazol", fixed: true });
    expect(texts("losratan")[0]).toBe("Losartán");
    expect(texts("kitadool")[0]).toBe("Kitadol");
    expect(texts("bicicleta")).toEqual([]);
  });
});
