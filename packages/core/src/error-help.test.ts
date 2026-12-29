import { describe, expect, it } from "vitest";
import { explainError } from "./error-help";

describe("errores en simple", () => {
  it("producto que ya no está: le toca a la persona", () => {
    expect(explainError("not_found: La tienda ya no muestra este producto", "product")).toMatchObject({ what: "La tienda ya no muestra este producto.", yours: true });
  });
  it("el mismo código se explica según dónde pasó", () => {
    expect(explainError("HTTP 403", "store").what).toBe("La tienda no dejó entrar a la app.");
    expect(explainError("HTTP 403", "key").yours).toBe(true);
    expect(explainError("HTTP 401", "key").todo).toMatch(/Ajustes/);
  });
  it("lo pasajero no le pide nada", () => {
    for (const e of ["HTTP 503", "timeout: The operation was aborted", "TIMED-OUT", "network: fetch failed", "HTTP 429", "Se acabó el saldo gratis de este mes."]) expect(explainError(e, "store").yours, e).toBe(false);
  });
  it("nunca muestra el texto técnico ni queda sin respuesta", () => {
    expect(explainError("xyz raro", "store").todo).toBeTruthy();
    expect(explainError(null, "key").what).not.toMatch(/HTTP|null/);
  });
});
