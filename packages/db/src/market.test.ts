import type { SearchResult } from "@rastreador/core";
import { expect, it } from "vitest";
import { cheaperIn } from "./market";

const r = (title: string, priceNormal: number, extra: Partial<SearchResult> = {}): SearchResult => ({ storeId: "hites", url: `https://x.cl/${priceNormal}`, title, priceNormal, stockStatus: "in_stock", ...extra });

it("descarta la oferta solo si el MISMO producto está más barato en otra tienda", () => {
  const offer = { title: "Genérico Mousepad Gamer Fantech Mpr800s Rgb Sakura Edition 78x30 Cm", price: 60990, url: "https://lider.cl/ip/1" };
  expect(cheaperIn(offer, [r("Mousepad Gamer Fantech MPR800S RGB Sakura", 34990), r("Mousepad Gamer Fantech MPR800S RGB", 39990)])).toEqual({ storeId: "hites", price: 34990 });
  // Otro modelo, casi el mismo precio, agotado, demasiado barato o la misma publicación: no cuentan.
  expect(cheaperIn(offer, [r("Mousepad Gamer Fantech MP905 RGB", 40000), r("Mousepad Fantech MPR800S", 60000), r("Mousepad Fantech MPR800S", 40000, { stockStatus: "out_of_stock" }), r("Mousepad Fantech MPR800S", 9990), r("Mousepad Fantech MPR800S", 50000, { url: offer.url })])).toBeUndefined();
});
