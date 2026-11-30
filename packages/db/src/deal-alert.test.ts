import { describe, expect, it } from "vitest";
import { buyLinks, dealAlert, imageLink, originalMessageUrl } from "./radar";

describe("dealAlert", () => {
  it("aviso corto: producto, precio, tienda, por qué y links con nombre", () => {
    const { html, plain } = dealAlert({
      reasons: ['🔥 Oferta destacada: −61% · 3 personas pidieron el link · dice "precio historico"'],
      hot: true,
      channelTitle: "Ofertas 🦈 70% Free",
      text: "✅ CRank 💥 Mercado Libre Organizador De Cubiertos <Extensible>. 🔎 | 🦈\nVendedor Disparo\n\n$16.490 -> $6.440 (60.95%)",
      links: ["https://articulo.mercadolibre.cl/MLC-1-organizador-_JM"],
      storeLinks: [],
      prices: [16490, 6440],
      discountPct: 61,
      originalUrl: "https://t.me/ofertasshark_70_free/1",
      radarUrl: "https://rastreador.example/radar",
    });
    expect(html).toContain('<a href="https://rastreador.example/radar">📊 Rastreador</a>');
    expect(html).toContain("🔥 <b>Oferta destacada</b>");
    expect(html).toContain("<b>Organizador De Cubiertos &lt;Extensible&gt;</b>");
    expect(html).toContain("💰 <b>$6.440</b>  (antes <s>$16.490</s>, −61%)");
    expect(html).toContain("🏬 Mercado Libre");
    expect(html).toContain('<i>Por qué: 3 personas pidieron el link, dice "precio historico"</i>'.replace(/"/g, "&quot;"));
    expect(html).toContain('<a href="https://articulo.mercadolibre.cl/MLC-1-organizador-_JM">🛒 Comprar en Mercado Libre</a>');
    expect(html).not.toContain("Vendedor");
    expect(plain).toContain("🛒 Comprar en Mercado Libre: https://articulo.mercadolibre.cl/MLC-1-organizador-_JM");
    expect(plain).not.toMatch(/<[a-z]/);
  });

  it("solo un link: nombre desde la URL, sin precio ni % inventados", () => {
    const url = "https://www.falabella.com/falabella-cl/product/125364026/Sony-Control-Inalambrico-DualSense%E2%84%A2-White-PS5/125364027";
    const { html } = dealAlert({
      reasons: ['Menciona "dualsense", que sigues'],
      hot: false,
      channelTitle: "bunnymoney chat",
      text: url,
      links: [url],
      storeLinks: [{ url, storeName: "Falabella" }],
      prices: [],
      discountPct: null,
    });
    expect(html).toContain("<b>Sony Control Inalambrico DualSense White PS5</b>");
    expect(html).not.toContain("💰");
    expect(html).not.toContain("%E2%84%A2</");
  });

  it("la imagen redimensionada de un agregador es foto, no link para comprar", () => {
    const img = "https://img2.ofertasshark.cl/abc/rs:fit:800:800:1/f:jpg/aHR0cHM6Ly9pbWFnZXM";
    const shop = "https://www.ofertasshark.cl/product/66446a26/Miradas-azucaradas?utm_source=telegram";
    expect(imageLink([shop, img])).toBe(img);
    expect(buyLinks([img, shop], [])).toEqual([shop]);
  });

  it("link al mensaje de un grupo privado", () => {
    expect(originalMessageUrl({ handle: null, chatId: -1001234567890 }, 55)).toBe("https://t.me/c/1234567890/55");
    expect(originalMessageUrl({ handle: null, chatId: -4567 }, 55)).toBeUndefined();
  });
});
