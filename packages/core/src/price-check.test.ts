import { describe, expect, it } from "vitest";
import { checkKey, providerFromKey, type LlmProvider } from "./llm";
import { apifyLeft, parsePriceCheck, priceCheck, verdictText } from "./price-check";
import { matchesQuery, parseQuery, sameProduct, variantConflict, variantOf } from "./search";
import type { SearchResult } from "./types";

const p = providerFromKey({ provider: "apify", key: "secreta123" }) as LlmProvider;
const q = parseQuery("tv samsung 55");
const row = (extra: object, stats: object) => ({ storeName: "Falabella", name: 'Smart TV Samsung 55" 4K', url: "https://www.falabella.com/p/1", price: 400990, internetPrice: 400990, regularPrice: 600990, ...extra, priceStats: { minPrice: 394990, minPriceDate: "2026-10-23", firstSeen: "2026-07-15", ...stats } });
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
const limits = (used: number, max = 5) => json({ data: { limits: { maxMonthlyUsageUsd: max }, current: { monthlyUsageUsd: used } } });

describe("parsePriceCheck", () => {
  const verdict = (extra: object, stats: object) => {
    const i = parsePriceCheck([row(extra, stats)], q, "2026-12-26")[0]!;
    return [i.verdict, verdictText(i, "2026-12-26").replace(/\s/g, " ")];
  };
  it("distingue una oferta nueva de un precio que ya existía", () => {
    expect(verdict({}, { verdict: "historical_low", minPriceDate: "2026-12-25" })).toEqual(["low", "Buen precio: el más bajo registrado desde el 15 jul"]);
    expect(verdict({}, { verdict: "historical_low" })).toEqual(["repeat", "Igual a su precio más bajo registrado (23 oct)"]);
    expect(verdict({}, { verdict: "above_low" })[1]).toMatch(/Ha estado más barato: \$\s?394\.990 el 23 oct/);
    expect(verdict({}, { verdict: "above_low", minPriceDate: "2024-10-12" })[1]).toMatch(/el 12 oct 2024$/);
    expect(verdict({}, { verdict: "insufficient_data" })[0]).toBe("unknown");
  });
  it("incluye los televisores Mini LED y Ultra HD", () => {
    const names = ['55" Mini LED M70H 4K Samsung', 'Led 55" Samsung U8000H / Ultra HD 4K Smart TV', '55" MiniLED Samsung Smart TV'];
    expect(parsePriceCheck(names.map((name) => row({ name }, {})), q, "2026-12-26")).toHaveLength(3);
    expect(parsePriceCheck([row({ name: "Apple iPhone 13 mini 128GB" }, {})], parseQuery("iphone 13"), "2026-12-26")).toHaveLength(0);
  });
  it("no junta una tele Mini LED con una LED, salvo que sea el mismo modelo", () => {
    const tv = (storeId: string, title: string) => ({ storeId, storeName: storeId, title, brand: "Samsung", url: `https://${storeId}.cl/p`, price: 300000 }) as unknown as SearchResult;
    const mini = tv("paris", '55" Mini LED M70H 4K Samsung Vision AI Smart TV (2026)');
    for (const t of ['Smart TV LED 55" Samsung 4K UHD', '55" Crystal UHD U8500H 4K Samsung Vision AI Smart TV (2026)']) expect(sameProduct(mini, tv("ripley", t))).toBe(false);
    expect(sameProduct(mini, tv("lider", '55" M70H 4K Samsung Vision AI Smart TV (2026)'))).toBe(true);
  });
  it("une la misma tele aunque la tienda no escriba las pulgadas", () => {
    const tv = (storeId: string, title: string) => ({ storeId, storeName: storeId, title, brand: "Samsung", url: `https://${storeId}.cl/p`, price: 300000 }) as unknown as SearchResult;
    const hites = tv("hites", "55 Mini Led M70h 4k Samsung Smart Tv 2026");
    expect(sameProduct(tv("paris", '55" Mini LED M70H 4K Samsung Vision AI Smart TV (2026)'), hites)).toBe(true);
    expect(sameProduct(tv("ripley", "SMART TV SAMSUNG MINI LED 4K UHD 55” M70H"), hites)).toBe(true);
    // Otro tamaño, otra serie u otra tele: no.
    for (const t of ['65" Mini LED M70H 4K Samsung Vision AI Smart TV (2026)', "65 Mini Led M70h 4k Samsung Smart Tv 2026", "55 Mini Led M75h 4k Samsung Smart Tv 2026", "55 Crystal Uhd U8500h 4k Samsung Smart Tv 2026"])
      expect(sameProduct(tv("lider", t), hites), t).toBe(false);
    const same = (a: string, b: string) => sameProduct(tv("a", a), tv("b", b)) && !variantConflict(a, b);
    expect(same('Led 55" Samsung U8000H / Ultra HD 4K / Vision AI Smart TV 2026', 'Televisor 55" Crystal UHD U8000H 4K Samsung Vision AI Smart TV (2026)')).toBe(true);
    expect(same('55" Crystal UHD U8500H 4K Samsung (2026) + Control por Voz', '55" Crystal UHD U8500H 4K Samsung (2026)')).toBe(true);
    expect(same('55" Crystal UHD U8500H 4K Samsung (2026) + Soundbar', '55" Crystal UHD U8500H 4K Samsung (2026)')).toBe(false);
    expect(variantOf(hites.title)).toEqual(["55pulg"]);
    expect(variantOf("Soporte para TV 32 a 55 pulgadas")).toEqual(["55pulg"]);
  });
  it("encuentra la tele aunque el tamaño vaya junto a TV en la búsqueda", () => {
    for (const s of ["tv 55 samsung", "tv samsung 55"]) for (const t of ['Samsung 55" Crystal UHD Smart TV', "55 Crystal Uhd U8500h 4k Samsung Smart Tv 2026", 'Smart TV 55" Samsung']) expect(matchesQuery(parseQuery(s), t), `${s} / ${t}`).toBe(true);
    expect(matchesQuery(parseQuery("tv 55 samsung"), 'Samsung 65" Crystal UHD Smart TV')).toBe(false);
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
