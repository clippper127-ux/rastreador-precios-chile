import type { SearchResult } from "@rastreador/core";
import { expect, it } from "vitest";
import { sameFalabella } from "./falabella";

it("toma solo el resultado con el mismo producto, nunca uno parecido", () => {
  const r = (url: string, priceNormal: number): SearchResult => ({ storeId: "falabella", url, title: "Polera oversize", priceNormal, stockStatus: "in_stock" });
  const results = [r("https://www.falabella.com/falabella-cl/product/111/polera/111", 9990), r("https://www.falabella.com/falabella-cl/product/222/polera-oversize/222", 24990)];
  expect(sameFalabella(results, "https://www.falabella.com/falabella-cl/product/222/otro-nombre/222")?.priceNormal).toBe(24990);
  expect(sameFalabella(results, "https://www.falabella.com/falabella-cl/product/333/polera/333")).toBeUndefined();
});
