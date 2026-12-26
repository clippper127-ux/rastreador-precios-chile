import { describe, expect, it } from "vitest";
import { ODUM } from "@rastreador/core";
import { buyLinks, fetchOdum, fetchOdumEnded, fetchOdumReplies, fetchOdumThread } from "./radar";

it("fetchOdumThread: solo respuestas nuevas con oferta, y avanza aunque no haya ninguna", async () => {
  const html = [[41, "Hoy 30% en Rappi<br />VIEJOENE26"], [42, "Hoy 30% en Rappi<br />CENCOENE27"], [43, "gracias!"]]
    .map(([i, t]) => `<a data-content="post-${i}"><time datetime="2027-01-02T10:00:00-0300" itemprop="datePublished">x</time><div class="bbWrapper">${t}</div><i class="js-selectToQuoteEnd">`)
    .join("");
  const r = await fetchOdumThread(ODUM.threads[0], 41, { waitMs: 0, page: async () => html });
  expect(r.lastId).toBe(43);
  expect(r.posts.map((p) => [p.id, p.text])).toEqual([[42, "🎯 Rappi\nCupón: CENCOENE27 Hoy 30% en Rappi"]]);
});


describe("fetchOdumReplies (tema de los 6 dígitos)", () => {
  const html = (page: number, ids: number[]) =>
    `<link rel="canonical" href="https://odum.cl/tema/x.40599/page-${page}" />` +
    ids.map((i) => `<a data-content="post-${i}"><time datetime="2026-12-27T10:00:00-0300" itemprop="datePublished">x</time><div class="bbWrapper">hola</div><i class="js-selectToQuoteEnd">`).join("");
  const run = async (last: number) => {
    const opened: string[] = [];
    const pages: Record<string, string> = { latest: html(9, [41, 42]), "page-8": html(8, [31, 32]), "page-7": html(7, [21, 22]), "page-6": html(6, [11]) };
    const r = await fetchOdumReplies("https://odum.cl/tema/x.40599/", last, { waitMs: 0, page: async (u) => (opened.push(u.split("/").pop()!), pages[u.split("/").pop()!]!) });
    return { ids: r.map((x) => x.id), opened };
  };

  it("abre páginas anteriores solo si quedaron respuestas sin leer, con un máximo de 3", async () => {
    expect(await run(41)).toEqual({ ids: [41, 42], opened: ["latest"] });
    expect(await run(31)).toEqual({ ids: [31, 32, 41, 42], opened: ["latest", "page-8"] });
    expect((await run(5)).opened).toEqual(["latest", "page-8", "page-7"]);
    expect((await run(0)).opened).toEqual(["latest", "page-8"]);
  });

  it("si la página no se entiende, falla en vez de darla por leída", async () => {
    await expect(fetchOdumReplies("https://odum.cl/tema/x.40599/", 1, { page: async () => "<html>" })).rejects.toThrow();
  });
});

describe("fetchOdum (temas nuevos del foro)", () => {
  const feed = (ids: number[]) => ids.map((i) => `<item><title>Tema ${i}</title><link>https://odum.cl/tema/t.${i}/</link></item>`).join("");
  const page = (opened: string[]) => async (url: string) => {
    if (url.includes(".243/")) return feed([28872, 107, 106, 105, 104, 103, 102, 101].map((i) => (i === 28872 ? 50 : i)));
    if (url.includes(".376/")) return feed([108, 101]);
    opened.push(url);
    if (url.includes(".103/")) throw new Error("HTTP 500");
    return `<div class="bbWrapper">Texto $5.990</div><div class="js-selectToQuoteEnd">`;
  };

  it("abre solo los nuevos, de a 5 y del más antiguo al más nuevo; los que siguen quedan para la próxima", async () => {
    const opened: string[] = [];
    const r = await fetchOdum(101, { page: page(opened), waitMs: 0 });
    expect(r.posts.map((p) => p.id)).toEqual([102, 103, 104, 105, 106]);
    expect(r.lastId).toBe(106);
    expect(opened).toHaveLength(5);
    // El que no se pudo abrir conserva su título.
    expect(r.posts[1]!.text).toBe("Tema 103");
    expect(r.posts[0]!.text).toContain("$5.990");
  });

  it("al agregarlo trae los más recientes, y sin novedades no abre nada", async () => {
    expect((await fetchOdum(0, { newest: true, page: page([]), waitMs: 0 })).posts.map((p) => p.id)).toEqual([104, 105, 106, 107, 108]);
    const opened: string[] = [];
    expect(await fetchOdum(108, { page: page(opened), waitMs: 0 })).toMatchObject({ posts: [], lastId: 108 });
    expect(opened).toEqual([]);
  });

  it("dice qué temas siguen en las secciones de ofertas, también los ya leídos", async () => {
    expect(new Set((await fetchOdum(108, { page: page([]), waitMs: 0 })).live)).toEqual(new Set([50, 101, 102, 103, 104, 105, 106, 107, 108]));
  });

  it("fetchOdumEnded: junta las dos secciones de vencidos; si una falla no da una lista a medias", async () => {
    expect(await fetchOdumEnded(async (url) => feed(url.includes(".249/") ? [90, 91] : [91, 92]))).toEqual([90, 91, 92]);
    await expect(
      fetchOdumEnded(async (url) => {
        if (url.includes(".397/")) throw new Error("HTTP 500");
        return feed([90]);
      }),
    ).rejects.toThrow("HTTP 500");
  });
});

describe("buyLinks (links para comprar en avisos del Radar)", () => {
  it("descarta imágenes, CDNs, buscadores y Telegram; abre afiliados", () => {
    expect(
      buyLinks(
        [
          "https://easycl.vtexassets.com/arquivos/ids/1/x.jpg",
          "https://images.falabella.com/x",
          "https://cdn.tienda.cl/a",
          "https://www.google.cl/search?q=x",
          "https://t.me/canal",
          "https://ad.soicos.com/-1on8?dl=https://www.easy.cl/audifono/p",
          "https://cdnshop.cl/p",
        ],
        [],
      ),
    ).toEqual(["https://www.easy.cl/audifono/p", "https://cdnshop.cl/p"]);
  });
});
