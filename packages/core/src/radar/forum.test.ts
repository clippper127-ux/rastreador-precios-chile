import { describe, expect, it } from "vitest";
import { analyzeDealText, dealCard, extractCoupons } from "./index";
import { forumBins, isOdum, parseForumFeed, parseForumReplies, parseForumTopic, postUrl, type ForumReply } from "./forum";

describe("tema de los 6 primeros dígitos", () => {
  const say = (text: string, quote = "", id = 1): ForumReply => ({ id, at: new Date("2026-12-26T12:00:00Z"), text, quote });
  const read = (...r: ForumReply[]) => forumBins(r).map((b) => [b.bin, b.bank, b.type, b.tier].filter(Boolean).join(" "));

  it("lee las respuestas sin el nombre de quien escribe ni la firma", () => {
    const html = `<link rel="canonical" href="https://odum.cl/tema/x.40599/page-9" />
<article data-content="post-901" ><time  class="u-dt" datetime="2026-12-27T10:00:00-0300" itemprop="datePublished">x</time>
<div class="bbWrapper"><blockquote class="bbCodeBlock"><div class="bbCodeBlock-title">
<a href="#">Persona dijo:</a></div><div class="bbCodeBlock-content">Alguien tiene la <b>Cencosud black</b>?</div></blockquote>
559207 deberia ser ese.</div>
<div class="js-selectToQuoteEnd">&nbsp;</div><div class="bbWrapper">firma 456789</div></article>`;
    const r = parseForumReplies(html);
    expect(r.page).toBe(9);
    expect(r.replies).toHaveLength(1);
    expect(r.replies[0]!.text).toBe("559207 deberia ser ese.");
    expect(r.replies[0]!.quote).not.toContain("Persona");
    expect(read(...r.replies)).toEqual(["559207 Cencosud black"]);
  });

  it("toma banco, tipo y categoría de la línea, de lo citado o de la pregunta anterior", () => {
    expect(read(say("TC\nCencosud Scotiabank MasterCard: 559202\nSantander Gold: 540477, 549162\nTD\nBanco Ripley: 639229"))).toEqual([
      "559202 Cencosud credito",
      "540477 Santander credito gold",
      "549162 Santander credito gold",
      "639229 Banco Ripley debito",
    ]);
    expect(read(say("Gold - 496672 Platinum - 421401", "alguien tiene Visa Scotia Gold y Visa Scotia Platinum ?"))).toEqual(["496672 Scotiabank gold", "421401 Scotiabank platinum"]);
    expect(read(say("alguien tiene copec pay?"), say("559391", "", 2))).toEqual(["559391 Copec Pay"]);
    expect(read(say("403351 412003\n414756", "digitos del banco BCI?"))).toEqual(["403351 BCI", "412003 BCI", "414756 BCI"]);
    // Lo ya sabido no se pierde al repetirlo sin detalle.
    expect(read(say("CMR ELITE 522468"), say("Cmr 522468", "", 2))).toEqual(["522468 Banco Falabella / CMR elite"]);
  });

  it("acepta 8 dígitos (guarda 6), y nunca una tarjeta completa, un precio ni uno que falló", () => {
    expect(read(say("Tenpo 5176 0851"), say("scotia signature 48947221", "", 2))).toEqual(["517608 Tenpo", "489472 Scotiabank signature"]);
    for (const t of ["BCI 4567 8912 3456 7890", "BCI 4567891234567890", "BCI 4567-8912-3456-7890", "BCI 456789 1234567890", "BCI 45678912 34567890", "pago $459990 con BCI", "BCI 144756", "el 559391 de copec pay no me sirvió"]) expect(read(say(t)), t).toEqual([]);
  });

  it("solo mira las respuestas nuevas", () => {
    expect(forumBins([say("BCI 456789", "", 5), say("BCI 456788", "", 6)], 5).map((b) => b.bin)).toEqual(["456788"]);
  });
});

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
