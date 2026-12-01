import { describe, expect, it } from "vitest";
import { probeSite, safeFetch } from "./sites";

describe("agregar sitio: protección contra links a redes internas", () => {
  it.each([
    ["http://tienda.cl/p", /https/],
    ["https://localhost/p", /pública/],
    ["https://127.0.0.1/p", /pública/],
    ["https://192.168.1.10/p", /pública/],
    ["https://[::1]/p", /pública/],
    ["https://tienda.cl:8080/p", /puerto/],
  ])("rechaza %s", async (url, msg) => {
    await expect(safeFetch(url)).rejects.toThrow(msg);
    const r = await probeSite(url);
    expect(r.ok).toBe(false);
  });

  it("link inválido", async () => {
    expect(await probeSite("no es un link")).toEqual({ ok: false, error: "Eso no parece un link válido." });
  });
});
