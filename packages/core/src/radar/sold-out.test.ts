import { describe, expect, it } from "vitest";
import { saysSoldOut, soldOutHeader } from "./sold-out";

describe("agotado según el grupo", () => {
  it.each(["Agotado", "agotada :(", "ya no hay", "Ya no queda", "sin stock", "se acabó", "Se agotó altiro", "no quedan unidades", "voló"])("sí: %s", (t) => {
    expect(saysSoldOut(t)).toBe(true);
  });
  it.each([
    "¿Está agotado?",
    "Está agotado?",
    "compren antes de que se agote",
    "casi agotado",
    "agotado en talla 42",
    "ya no hay cupones",
    "me llegó hoy, buenísimo",
    "no está agotado, recién compré",
    "volvió, estaba agotado",
  ])("no: %s", (t) => {
    expect(saysSoldOut(t)).toBe(false);
  });
  it("marca al inicio del mensaje", () => {
    expect(soldOutHeader("❌ AGOTADO\nParlante JBL $20.000")).toBe(true);
    expect(soldOutHeader("[Agotada] Parlante")).toBe(true);
    expect(soldOutHeader("Parlante JBL, casi agotado")).toBe(false);
    expect(soldOutHeader("Agotado en talla 40, quedan otras")).toBe(false);
  });
});
