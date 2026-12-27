import { describe, expect, it } from "vitest";
import { huntButton, huntReplyFrom, joinBlocks, parseTarget, targetInText } from "./bot-replies";
import { isPrivateIp, parseCommand, urlsInMessage, validWebhookSecret, webhookSecret } from "./telegram";

describe("links en mensajes de Telegram (ofertas reenviadas)", () => {
  it("toma URLs en texto, en entidades y en links con texto", () => {
    const text = "🔥 ERROR DE PRECIO 🔥 PS5 a $199.990 → https://www.paris.cl/ps5-600379999.html. ¡Corre! Ver oferta";
    const urls = urlsInMessage({
      text,
      entities: [{ type: "text_link", offset: text.indexOf("Ver oferta"), length: 10, url: "https://bit.ly/abc123" }],
    });
    expect(urls).toEqual(["https://bit.ly/abc123", "https://www.paris.cl/ps5-600379999.html"]);
  });

  it("lee el caption de fotos y agrega https a dominios sin esquema", () => {
    const caption = "Oferta: falabella.com/falabella-cl/product/1/x/2";
    expect(
      urlsInMessage({ caption, caption_entities: [{ type: "url", offset: 8, length: caption.length - 8 }] }),
    ).toEqual(["https://falabella.com/falabella-cl/product/1/x/2"]);
  });

  it("máximo 5 links por mensaje", () => {
    const text = Array.from({ length: 8 }, (_, i) => `https://t.co/${i}`).join(" ");
    expect(urlsInMessage({ text })).toHaveLength(5);
  });
});

describe("isPrivateIp", () => {
  it("bloquea redes internas y de la nube", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1"])
      expect(isPrivateIp(ip), ip).toBe(true);
  });
  it("deja pasar IPs públicas", () => {
    for (const ip of ["8.8.8.8", "200.1.2.3", "2606:4700::1111"]) expect(isPrivateIp(ip), ip).toBe(false);
  });
});

describe("comandos del bot", () => {
  it("lee el comando, el @bot y las variantes", () => {
    expect(parseCommand("/cupones paris")).toEqual({ name: "cupones", arg: "paris" });
    expect(parseCommand("/Lista@MiBot")).toEqual({ name: "lista", arg: "" });
    expect(parseCommand("/contraseña")).toEqual({ name: "clave", arg: "" });
    expect(parseCommand("/start abc_DEF-123")).toEqual({ name: "start", arg: "abc_DEF-123" });
    expect(parseCommand("paris")).toBeUndefined();
  });

  it("el webhook solo acepta el secreto derivado del token", () => {
    expect(webhookSecret("1:a")).toMatch(/^[0-9a-f]{64}$/);
    expect(validWebhookSecret("1:a", webhookSecret("1:a"))).toBe(true);
    for (const bad of [null, "", "x", webhookSecret("1:b")]) expect(validWebhookSecret("1:a", bad)).toBe(false);
  });
});

describe("respuestas del bot", () => {
  it("no pasa el largo máximo de Telegram ni corta un bloque", () => {
    const out = joinBlocks(Array.from({ length: 100 }, (_, i) => `<b>${i}${"x".repeat(100)}</b>`));
    expect(out.length).toBeLessThan(4096);
    expect(out.match(/<b>/g)!.length).toBe(out.match(/<\/b>/g)!.length);
  });

  it("el botón de buscar respeta los 64 bytes de Telegram", () => {
    expect(huntButton("paris")[0]![0]!.data).toBe("buscar:paris");
    expect(huntButton("ñ".repeat(40))).toEqual([]);
  });

  it("resultado de una búsqueda: escapa HTML, omite vencidos y links raros", () => {
    const src = (o: object) => ({ kind: "web" as const, title: "x", works: null, date: "2026-12-20", ...o });
    const { html } = huntReplyFrom(
      [
        { code: "PARIS10", store: "Paris", benefit: "<b>10%</b>", source: src({ url: "javascript:alert(1)" }) },
        { code: "VIEJO10", store: "Paris", validUntil: "2026-01-01", source: src({}) },
      ],
      "paris",
      "https://app.test/x",
      false,
      "2026-12-22",
    );
    expect(html).toContain("<code>PARIS10</code>");
    expect(html).toContain("10%&lt;/b&gt;");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("VIEJO10");
    expect(html).toContain("Sigo revisando");
    expect(html).toContain("<b>Descuentos en Paris</b>");
  });

  it("dice la tienda, en qué aplica y hasta cuándo; los de servicios no se ofrecen a quien busca un producto", () => {
    const promo = (bank: string, detail: string, url: string) => ({ type: "campana" as const, bank, store: "Palumbo", benefit: "40% de descuento, los miércoles", detail, validUntil: "2026-12-31", source: { kind: "banco" as const, title: bank, url, works: null, date: "2026-12-26" } });
    const items = [promo("Itaú", "40% en todos los productos", "https://itaubeneficios.cl/x/"), promo("Banco Ripley", "40% en corte de pelo", "https://otro.cl/a")];
    const { html } = huntReplyFrom(items, "palumbo", "https://app.test/x", true, "2026-12-26", "cera");
    expect(html).toBe(
      [
        "<b>Descuentos en Palumbo</b> (buscaste “cera”)",
        "💳 <b>Pagando con tarjeta o convenio</b>",
        '• <b>Itaú</b>: 40% de descuento, los miércoles\nEn toda la compra · hasta el 31/12 · <a href="https://itaubeneficios.cl/x/">página del banco</a>',
        "Hay 1 más solo para servicios: no sirve para comprar “cera”.",
        "<i>Confírmalos antes de pagar.</i>",
      ].join("\n\n"),
    );
    expect(huntReplyFrom([], "palumbo", "", true, "2026-12-26").html).toBe("No encontré descuentos vigentes en <b>Palumbo</b>.");
  });
});

describe("precio objetivo por chat", () => {
  it("entiende precios chilenos", () => {
    for (const t of ["25.000", "$25000", "25 lucas", "25k", "25 mil"]) expect(parseTarget(t), t).toBe(25000);
    for (const t of ["25", "hola", "4567 8912 3456 7890", ""]) expect(parseTarget(t), t).toBeUndefined();
  });
  it("lo lee junto al link solo si lo pide", () => {
    expect(targetInText("avísame bajo $25.000")).toBe(25000);
    expect(targetInText("Avisame si baja de 30 lucas")).toBe(30000);
    expect(targetInText("PS5 a $199.990")).toBeUndefined();
  });
});
