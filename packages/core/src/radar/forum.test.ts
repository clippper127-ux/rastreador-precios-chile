import { describe, expect, it } from "vitest";
import { analyzeDealText, dealCard, extractCoupons } from "./index";
import { isOdum, parseForumFeed, parseForumTopic, postUrl } from "./forum";

const FEED = `<rss><channel><title>OFERTAS</title><link>https://odum.cl/comunidad/ofertas.243/</link>
<item><title>Perfumes Dolce &amp; Gabbana $49.990</title><link>https://odum.cl/tema/perfumes-dolce-49-990.68365/</link></item>
<item><title><![CDATA[El Chat de ODUM]]></title><link>https://odum.cl/tema/el-chat-de-odum.28872/</link></item>
<item><title>Ajeno</title><link>https://otro.cl/tema/x.9/</link></item></channel></rss>`;

const TOPIC = `<h1 class="p-title-value"><span class="mercadolibre" dir="auto">MERCADO LIBRE📦</span><span class="label-append">&nbsp;</span>VERSACE $68.416 con Cupón</h1>
<time  class="u-dt" dir="auto" datetime="2026-12-26T10:39:36-0300" title="hoy" itemprop="datePublished">Hoy</time>
<div class="bbWrapper"><script type="application/json">{"lightbox_close": "Cerrar"}</script>
<div class="bbImageWrapper"><img src="https://odum.cl/attachments/p8-jpg.41621/" class="bbImage" /></div><br />
<div class="odumCoupon" data-code="COSMO10">
  <span class="odumCoupon-label"> CUPONES </span>
  <span class="odumCoupon-code"> COSMO10 </span>
</div><br />
<a href="https://odum.cl/miembros/x.1/">x</a>
<a href="https://meli.la/1w2Soty?a=1&amp;b=2" target="_blank">Versace Dylan Blue 200 ml - $ 80.490</a></div>
    <div class="js-selectToQuoteEnd">&nbsp;</div>
<div class="bbWrapper">Respuesta de otra persona</div>`;

describe("foro Odum", () => {
  it("lee los temas del canal RSS y descarta links de otros sitios", () => {
    expect(parseForumFeed(FEED).map((t) => [t.id, t.title])).toEqual([
      [68365, "Perfumes Dolce & Gabbana $49.990"],
      [28872, "El Chat de ODUM"],
    ]);
  });

  it("toma solo el primer mensaje: cupón, tienda, precio, foto y link", () => {
    const p = parseForumTopic(TOPIC, { id: 68367, title: "VERSACE $68.416 con Cupón", url: "https://odum.cl/tema/x.68367/" })!;
    expect(p.postedAt.toISOString()).toBe("2026-12-26T13:39:36.000Z");
    expect(p.text).toContain("Tienda: MERCADO LIBRE");
    expect(p.text).not.toMatch(/lightbox|Respuesta de otra/);
    expect(p.links).toEqual(["https://meli.la/1w2Soty?a=1&b=2"]);
    expect(p.photo).toBe("https://odum.cl/attachments/p8-jpg.41621/");
    expect(analyzeDealText(p.text).prices).toEqual([68416, 80490]);
    expect(extractCoupons(p.text).map((c) => c.code)).toEqual(["COSMO10"]);
  });

  it("el monto de un cupón no es el precio de un producto", () => {
    expect(dealCard({ text: "ALERTA DE CUPÓN $2.500 OFF en compras sobre 20 mil\n$2.500 OFF\nPago mínimo $20.000\nTope $15.000" }).now).toBeUndefined();
    expect(dealCard({ text: "Mouse inalámbrico Logitech $19.990\n$2.500 OFF con cupón" }).now).toBe(19990);
    expect(dealCard({ text: "Mouse inalámbrico Logitech\nAntes $29.990 ahora $19.990" })).toMatchObject({ before: 29990, now: 19990 });
  });

  it("sin mensaje legible no inventa nada", () => {
    expect(parseForumTopic("<html>Error</html>", { id: 1, title: "x", url: "https://odum.cl/tema/x.1/" })).toBeNull();
  });

  it("reconoce el foro y arma el link del original", () => {
    expect(["odum", "odum.cl", "https://odum.cl/tema/x.1/"].every(isOdum)).toBe(true);
    expect(["odumcl", "@odum_ofertas", "https://odum.cl.malo.com/"].some(isOdum)).toBe(false);
    expect(postUrl("odum.cl", 68367)).toBe("https://odum.cl/tema/68367/");
    expect(postUrl("ofertas", 5)).toBe("https://t.me/ofertas/5");
  });
});
