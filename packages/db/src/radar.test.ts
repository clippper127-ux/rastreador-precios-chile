import { describe, expect, it } from "vitest";
import { buyLinks, fetchOdum } from "./radar";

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
    expect(await fetchOdum(108, { page: page(opened), waitMs: 0 })).toEqual({ posts: [], lastId: 108 });
    expect(opened).toEqual([]);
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
