import { describe, expect, it } from "vitest";
import { checkKey, providerFromKey, type LlmProvider } from "./llm";
import { apifyLeft, parsePriceCheck, priceCheck, verdictText } from "./price-check";
import { parseQuery } from "./search";

const p = providerFromKey({ provider: "apify", key: "secreta123" }) as LlmProvider;
const q = parseQuery("tv samsung 55");
const row = (extra: object, stats: object) => ({ storeName: "Falabella", name: 'Smart TV Samsung 55" 4K', url: "https://www.falabella.com/p/1", price: 400990, internetPrice: 400990, regularPrice: 600990, ...extra, priceStats: { minPrice: 394990, minPriceDate: "2026-10-23", firstSeen: "2026-07-15", ...stats } });
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
const limits = (used: number, max = 5) => json({ data: { limits: { maxMonthlyUsageUsd: max }, current: { monthlyUsageUsd: used } } });

describe("parsePriceCheck", () => {
  const verdict = (extra: object, stats: object) => {
    const i = parsePriceCheck([row(extra, stats)], q, "2026-12-26")[0]!;
    return [i.verdict, verdictText(i).replace(/\s/g, " ")];
  };
  it("distingue una oferta nueva de un precio que ya existía", () => {
    expect(verdict({}, { verdict: "historical_low", minPriceDate: "2026-12-25" })).toEqual(["low", "Buen precio: el más bajo registrado desde el 15 jul"]);
    expect(verdict({}, { verdict: "historical_low" })).toEqual(["repeat", "Ya estaba a este precio el 23 oct: no es una oferta nueva"]);
    expect(verdict({}, { verdict: "above_low" })[1]).toMatch(/Ha estado más barato: \$\s?394\.990 el 23 oct/);
    expect(verdict({}, { verdict: "insufficient_data" })[0]).toBe("unknown");
  });
  it("quita lo que no es lo buscado y marca el precio con tarjeta", () => {
    const got = parsePriceCheck([row({ name: "Soporte de pared universal" }, {}), row({ price: 390990, cardPrice: 390990 }, {}), { name: 3 }], q, "2026-12-26");
    expect(got).toHaveLength(1);
    expect(got[0]!.withCard).toBe(true);
    expect(parsePriceCheck({ error: "x" }, q, "2026-12-26")).toEqual([]);
  });
});

describe("saldo de Apify", () => {
  it("nunca pasa de los US$5 gratis aunque la cuenta permita más", async () => {
    expect(await apifyLeft(p, async () => limits(4, 100))).toBe(1);
    expect(await apifyLeft(p, async () => limits(7, 100))).toBe(0);
    await expect(apifyLeft(p, async () => json({ data: {} }))).rejects.toThrow("consumo");
  });
  it("sin saldo no consulta; con saldo limita el cobro y no pone la clave en la dirección", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fake = (used: number) => (async (url: string, init?: RequestInit) => (calls.push({ url, init }), url.includes("/limits") ? limits(used) : json([row({}, {})], 201))) as unknown as typeof fetch;
    await expect(priceCheck(p, q, "2026-12-26", fake(4.99))).rejects.toThrow("sin saldo");
    expect(calls).toHaveLength(1);
    expect(await priceCheck(p, q, "2026-12-26", fake(1))).toHaveLength(1);
    expect(calls.at(-1)!.url).toContain("maxTotalChargeUsd=0.08");
    expect(calls.some((c) => c.url.includes("secreta123"))).toBe(false);
  });
  it("prueba la clave sin gastar", async () => {
    expect(await checkKey(p, async () => limits(1.5))).toMatchObject({ ok: true, note: "Te quedan US$3,50 gratis este mes." });
    expect(await checkKey(p, async () => json({}, 401))).toEqual({ ok: false, error: "Apify dice que la clave no es válida." });
  });
});
