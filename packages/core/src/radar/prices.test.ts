import { describe, expect, it } from "vitest";
import { hotScore } from "./hot";
import { hash53, historyEntries, mergeHistory, ownHistoryLine, priceCard, pricePoints, type OwnHistory, type PricePost } from "./prices";

const post = (text: string, links: string[] = [], at = "2026-12-24T15:00:00Z"): PricePost => ({ text, links, storeLinks: [], postedAt: new Date(at) });
const day = (s: string) => new Date(`${s}T12:00:00Z`);

describe("identidad del producto", () => {
  it("mismo link con otros parámetros = mismo producto; una portada no identifica", () => {
    const a = priceCard(post("Freidora $39.990", ["https://sitio.cl/producto/freidora-oster-5l?utm=1"]));
    const b = priceCard(post("OFERTA freidora $35.990", ["https://www.sitio.cl/producto/freidora-oster-5l/"]));
    expect(a.keys[0]).toBe(b.keys[0]);
    expect(priceCard(post("Todo a $9.990", ["https://sitio.cl/"])).keys).toEqual([]);
  });
  it("por nombre completo + tienda, aunque cambie el link; nombres cortos no", () => {
    const a = priceCard(post("#Falabella\nFreidora de Aire Oster Digital 5 L CKSTAF50\n$39.990", ["https://uno.cl/x"]));
    const b = priceCard(post("#Falabella\nFreidora de Aire Oster Digital 5 L CKSTAF50\n$35.990", ["https://dos.cl/y"]));
    expect(a.keys.length).toBe(1);
    expect(a.keys).toEqual(b.keys);
    expect(priceCard(post("#Falabella\nZapatilla Mujer\n$9.990")).keys).toEqual([]);
  });
  it("hash estable y exacto en un number", () => {
    expect(hash53("u:x")).toBe(hash53("u:x"));
    expect(Number.isSafeInteger(hash53("cualquier cosa"))).toBe(true);
  });
});

it("aporta el precio de hoy y el historial escrito en el mensaje", () => {
  const p = post("Tetera eléctrica Oster 1.7 L acero\n$20.000 -> $12.990\nPrecio histórico 📉\n26/11/2026 $15.195\n12/11/2026 $16.490", ["https://sitio.cl/producto/tetera-1"]);
  const url = priceCard(p).keys[0]!;
  expect(pricePoints(p).filter((x) => x.key === url)).toEqual([
    { key: url, day: "2026-12-24", price: 12990 },
    { key: url, day: "2026-11-26", price: 15195 },
    { key: url, day: "2026-11-12", price: 16490 },
  ]);
});

describe("con historial propio", () => {
  const h: OwnHistory = { min: 20000, minAt: day("2026-12-05"), first: day("2026-11-20"), firstPrice: 30000, days: 6 };
  const base = { text: "Freidora Oster 5 L\n$60.000 -> $18.000 (70% OFF)", prices: [60000, 18000], discountPct: 70, flags: [], today: day("2026-12-24") };
  it("confirma una baja real y descarta la que ya estuvo más barata", () => {
    const sin = hotScore(base);
    const con = hotScore({ ...base, known: historyEntries(h) });
    expect(sin.reasons).toContain("sin historial para comprobar el descuento");
    expect(con.reasons.join()).toContain("10% real");
    const cara = hotScore({ ...base, text: "Freidora Oster 5 L\n$90.000 -> $27.000 (70% OFF)", prices: [90000, 27000], known: historyEntries(h) });
    expect(cara.reasons.join()).toContain("no es más barato que antes");
    expect(cara.score).toBeLessThan(sin.score);
  });
  it("junta historiales y lo explica en el aviso", () => {
    const m = mergeHistory([h, { ...h, min: 19000, minAt: day("2026-12-10"), first: day("2026-12-10"), days: 2 }])!;
    expect([m.min, m.first.toISOString().slice(0, 10), m.days]).toEqual([19000, "2026-11-20", 6]);
    expect(ownHistoryLine(18000, m)).toContain("Más barato que nunca");
    expect(ownHistoryLine(19000, m)).toContain("Igual a su mejor precio");
    expect(ownHistoryLine(25000, m)).toContain("estuvo a $19.000 el 10/12");
    expect(ownHistoryLine(18000, { ...h, days: 1 })).toBeUndefined();
  });
});

describe("señales de Telegram", () => {
  const p = { text: "Audífonos $9.990", prices: [9990], flags: [], reactions: 0 };
  it("reenvíos sobre lo normal del canal suman; lo normal no", () => {
    expect(hotScore({ ...p, forwards: 30, views: 1000, forwardRate: 0.005 }).score).toBe(2);
    expect(hotScore({ ...p, forwards: 30, views: 1000, forwardRate: 0.03 }).score).toBe(0);
    expect(hotScore({ ...p, viewsRatio: 2 }).score).toBe(1);
  });
  it("las reacciones negativas restan", () => {
    expect(hotScore({ ...p, badReactions: 5, reactions: 1 }).score).toBe(-4);
    expect(hotScore({ ...p, badReactions: 3, reactions: 20 }).score).toBeGreaterThan(0);
  });
});
