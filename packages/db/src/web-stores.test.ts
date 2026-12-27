import { parseQuery } from "@rastreador/core";
import { expect, it } from "vitest";
import type { SiteProbe } from "./sites";
import { findWebStores } from "./web-stores";

const page = (url: string, title: string) => ({ url, title, content: "" });
const ok = (title: string, priceNormal: number, host: string): SiteProbe => ({ ok: true, name: host, host, snapshot: { url: `https://${host}/x`, title, priceNormal, stockStatus: "in_stock", source: "server", fetchedAt: new Date() } });

it("solo pone precio si la página es del producto; lo demás queda como link y lo borrado se quita", async () => {
  const pages = ["uno", "dos", "tres", "cuatro"].map((s) => page(`https://${s}.cl/cera-loreal-tecni-art`, "Cera Loreal Tecni Art Web"));
  const answers: Record<string, SiteProbe> = {
    "uno.cl": ok("Cera Web Tecni Art L'Oréal", 19990, "uno.cl"),
    "dos.cl": ok("Suavecito Kids Pomade", 16000, "dos.cl"),
    "tres.cl": { ok: false, kind: "blocked", error: "" },
    "cuatro.cl": { ok: false, kind: "not_found", error: "" },
  };
  const got = await findWebStores({} as never, parseQuery("cera loreal tecni art"), [], { search: async () => pages, probe: async (u) => answers[new URL(u).hostname]! });
  expect(got.results.map((r) => [r.storeId, r.priceNormal])).toEqual([["web:uno.cl", 19990]]);
  expect(got.links.map((l) => l.store).sort()).toEqual(["Dos", "Tres"]);
});

it("una página que no responde no frena a las demás: queda como link", async () => {
  const pages = ["uno", "pegada"].map((s) => page(`https://${s}.cl/cera-loreal-tecni-art`, "Cera Loreal Tecni Art Web"));
  const probe = (u: string) => (u.includes("pegada") ? new Promise<SiteProbe>(() => {}) : Promise.resolve(ok("Cera Loreal Tecni Art Web", 19990, "uno.cl")));
  const got = await findWebStores({} as never, parseQuery("cera loreal tecni art"), [], { search: async () => pages, probe, readMs: 20 });
  expect(got.results).toHaveLength(1);
  expect(got.links.map((l) => l.store)).toEqual(["Pegada"]);
});
