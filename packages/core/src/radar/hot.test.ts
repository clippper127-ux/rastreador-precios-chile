import { dealCard } from "./card";
import { describe, expect, it } from "vitest";
import { analyzeDealText } from "./index";
import { chatBuzz, dealFingerprint, hotScore, isGeneric, HOT_LEVELS, isLinkAsk, linkAsksByPost } from "./hot";

const score = (text: string, extra: Partial<Parameters<typeof hotScore>[0]> = {}, words: string[] = []) => {
  const a = analyzeDealText(text);
  return hotScore({ text, prices: a.prices, discountPct: a.discountPct, flags: a.flags, ...extra }, words);
};

// Mensajes reales de bots de ofertas (2026-12-06).
const TODAY = new Date(2026, 11, 6);
const CORTINA = `🔥 SRank Mercado Libre Cortina Roller Bambu Natural Grueso 90x200 Cm Protección Uv. 🔎 | 🦈
Vendedor Mayd World

$189.900 -> $18.990 (90%)
PRODUCTO (1)

Precio histórico 📉
02/12/2026 $189.900
24/11/2026 $18.990
20/11/2026 $17.090`;
const MENTOS = `🚨 ARank 💥 Tottus Mentos Masticables Sabor Frutas 106 Gr. 🔎 | 🦈

$3.090 -> $2.790 -> $618 (80%)
PRODUCTO

Precio histórico 📉
22/09/2026 $2.790
15/09/2026 $3.090
11/09/2026 $3.190`;
const ENJUAGUE = `🚨 ARank 💥 Mercado Libre Oral Fresh Menta Fresca 250 Ml. 🔎 | 🦈
Vendedor BRINEX

$9.990 -> $1.990 (80,08%)
PRODUCTO (1)

Precio histórico 📉
05/12/2026 $9.990`;

// Historial que empieza hace pocos días, siempre al precio inflado (2026-12-08).
const SMARTWATCH = `🅱️ BRank 💥 Mercado Libre Smart Watch Gps Smartwatch Amoled 3 Atm Sport Gps Funda Negra. 🔎 | 🦈
Vendedor GOOJODOQ
$417.800 -> $413.898 -> $112.541 (73.06%)
PRODUCTO (1)

Precio histórico 📉
07/12/2026 $413.898
04/12/2026 $417.800
04/12/2026 $413.898`;

describe("descuento contra el historial del bot", () => {
  it("historial de pocos días no confirma el descuento (pudo publicarse ya inflado)", () => {
    const r = score(SMARTWATCH, { hasLink: true, today: new Date(2026, 11, 8) });
    expect(r.score).toBeLessThan(HOT_LEVELS[2].minScore);
    expect(r.reasons).toContain("sin historial para comprobar el descuento");
  });
  it("pero sí sirve para descartar: si ya estuvo más barato, no es oferta", () => {
    const corta = CORTINA.replace("02/12/2026", "05/12/2026").replace("24/11/2026", "05/12/2026").replace("20/11/2026", "04/12/2026");
    expect(score(corta, { hasLink: true, today: TODAY }).reasons.join()).toMatch(/no es más barato que antes/);
  });
  it("'−90%' sobre un precio inflado de un día: ya estuvo más barato → no destaca", () => {
    const r = score(CORTINA, { hasLink: true, today: TODAY });
    expect(r.score).toBeLessThan(HOT_LEVELS[3].minScore);
    expect(r.reasons.join()).toMatch(/no es más barato que antes: estuvo a \$17\.090 el 20\/11/);
  });
  it("bajo el precio más bajo del historial → sí destaca", () => {
    const r = score(MENTOS, { hasLink: true, today: TODAY });
    expect(r.score).toBeGreaterThanOrEqual(HOT_LEVELS[2].minScore);
    expect(r.reasons).toContain("bajo su precio más bajo del último año");
  });
  it("sin historial que compruebe el 'antes' (solo repite ese precio) → no alcanza solo", () => {
    const r = score(ENJUAGUE, { hasLink: true, today: TODAY });
    expect(r.score).toBeLessThan(HOT_LEVELS[2].minScore);
    expect(r.reasons).toContain("sin historial para comprobar el descuento");
  });
  it("el encabezado 'Precio histórico' del bot no cuenta como palabra de oferta", () => {
    expect(score(CORTINA, { today: TODAY }).reasons.join()).not.toMatch(/dice/);
  });
});

describe("hotScore", () => {
  it("mensaje normal no destaca", () => {
    expect(score("Notebook Lenovo a $399.990 en Paris").score).toBeLessThan(HOT_LEVELS[3].minScore);
  });
  it("descuento alto + palabras destaca", () => {
    const r = score("🔥🔥 Bloqueador Eucerin -75% quedan pocos, corran!");
    expect(r.score).toBeGreaterThanOrEqual(HOT_LEVELS[2].minScore);
    expect(r.reasons.join(" ")).toMatch(/75%/);
  });
  it("precio antes y después", () => {
    const r = score("Bloqueador Isdin antes $19.990 ahora $4.990");
    expect(r.reasons.some((x) => x.includes("baja de precio de 75%"))).toBe(true);
  });
  it("reacción del grupo suma aunque el texto sea pobre", () => {
    const r = score("bloqueadores a luca en lider", { reactions: 25, replies: 12 });
    expect(r.score).toBeGreaterThanOrEqual(HOT_LEVELS[2].minScore);
  });
  it("una conversación sin precio, descuento ni link no es oferta aunque tenga respuestas", () => {
    const r = score("me causa gracia que paguen 5 mil por un grupo vip", { replies: 7, reactions: 10, buzz: { count: 6, word: "vip" } });
    expect(r.score).toBe(0);
  });
  it("respuestas en un mensaje con link sí suman", () => {
    const r = score("miren esto", { replies: 10, hasLink: true });
    expect(r.reasons).toContain("10 respuestas");
  });
  it("palabras del usuario (sin tildes)", () => {
    expect(score("Está tiradísimo el café", {}, ["tiradisimo"]).reasons.join()).toMatch(/tiradisimo/);
    expect(score("Está tiradísimo el café").reasons.join()).not.toMatch(/tiradisimo/);
  });
  it("bajo mínimo histórico", () => {
    expect(score("PS5 a $299.990", { historicalMin: 349_990 }).reasons).toContain("bajo su mínimo histórico");
  });
  it("palabra completa, no parte de otra", () => {
    expect(score("corredor de propiedades").reasons.join()).not.toMatch(/corre/);
  });
});

describe("dealFingerprint", () => {
  it("misma oferta en dos grupos → misma huella", () => {
    expect(dealFingerprint("Bloqueador -75%! https://x.cl/a", [])).toBe(dealFingerprint("bloqueador  -75% https://otro.cl", []));
    expect(dealFingerprint("x", ["https://www.lider.cl/p/1"])).toBe("u:https://www.lider.cl/p/1");
  });
});

describe("chatBuzz", () => {
  const at = (min: number) => new Date(Date.UTC(2026, 10, 25, 12, min));
  it("varios mensajes del mismo producto en poco rato", () => {
    const posts = [
      { id: 1, text: "Bloqueadores Eucerin a luca en Preunic!", postedAt: at(0) },
      { id: 2, text: "se lograron los bloqueadores", postedAt: at(5) },
      { id: 3, text: "me quedé sin bloqueador :(", postedAt: at(9) },
      { id: 4, text: "a mí me llegó el bloqueador", postedAt: at(20) },
      { id: 5, text: "compré 3 bloqueadores", postedAt: at(30) },
      { id: 6, text: "alguien sabe del notebook?", postedAt: at(31) },
      ...Array.from({ length: 10 }, (_, i) => ({ id: 100 + i, text: `mensaje random ${i} sobre otras cosas`, postedAt: at(40 + i) })),
    ];
    const b = chatBuzz(posts).get(1);
    expect(b?.word).toBe("bloqueador");
    expect(b?.count).toBe(4);
    expect(hotScore({ text: posts[0]!.text, prices: [], flags: [], buzz: b }).score).toBeGreaterThanOrEqual(HOT_LEVELS[2].minScore);
  });
  it("las fichas de los bots no son gente conversando", () => {
    const card = (id: number, name: string) => ({ id, text: `✅ CRank Ripley ${name} 🔎\nVendedor Juguetería\n$17.990 -> $8.990 (50%)\nPRODUCTO`, postedAt: at(id) });
    const posts = [...["Peluche Oso", "Peluche Perro", "Peluche Gato", "Peluche Pez", "Peluche Pato", "Peluche León"].map((n, i) => card(i, n)), ...Array.from({ length: 12 }, (_, i) => ({ id: 50 + i, text: `mensaje random ${i}`, postedAt: at(20 + i) }))];
    expect(chatBuzz(posts).get(0)).toBeUndefined();
  });
});

it("99% es probable error de precio y destaca solo", () => {
  expect(score("Dscto. 99% Camisa $48.990 -> $25 (99%)").score).toBeGreaterThanOrEqual(HOT_LEVELS[2].minScore);
});

it("usa el descuento real cuando el canal lo informa", () => {
  expect(analyzeDealText("Bolso 🔥 80% OFF (67% Real) | $ 15.990").discountPct).toBe(67);
});
it("80% o más destaca en Normal", () => {
  expect(score("Juego Uno Dscto. 89% $5.490").score).toBeGreaterThanOrEqual(HOT_LEVELS[2].minScore);
});

describe("pedidos de link", () => {
  it("reconoce formas de pedir el link", () => {
    for (const t of ["link ?", "Link?", "pásame el link porfa", "Muéstrame directo del link", "¿dónde?", "en qué tienda?", "qué tienda es", "link pls"]) expect(isLinkAsk(t), t).toBe(true);
    for (const t of ["aquí el link https://x.cl", "Háblale a @tiobunny y te mandará los links de los grupos", "compré 3 bloqueadores", "el link de ayer no funcionó, lo probé varias veces y nada de nada"]) expect(isLinkAsk(t), t).toBe(false);
  });
  it("asigna el pedido a la oferta respondida o a la anterior", () => {
    const at = (m: number) => new Date(Date.UTC(2026, 10, 26, 12, m));
    const posts = [
      { id: 1, externalId: 100, text: "Bloqueador Eucerin a $4.990", postedAt: at(0), isOffer: true },
      { id: 2, externalId: 101, text: "jaja", postedAt: at(1), isOffer: false },
      { id: 3, externalId: 102, text: "link?", postedAt: at(2), isOffer: false },
      { id: 4, externalId: 103, text: "pásame el link", postedAt: at(3), replyTo: 100, isOffer: false },
      { id: 5, externalId: 104, text: "link?", postedAt: at(40), isOffer: false }, // muy tarde, sin oferta cerca
    ];
    expect(linkAsksByPost(posts).get(1)).toBe(2);
    expect(hotScore({ text: posts[0]!.text, prices: [4990], flags: [], linkAsks: 2 }).reasons).toContain("2 personas pidieron el link");
  });
});

describe("descuentos sobre precios inflados", () => {
  it("perfume con precio anterior de $1,9 millones no destaca", () => {
    const text = [
      "Giorgio Armani",
      "Set Perfume Stronger With You Intensely EDP Hombre 100 ml + 15 ml",
      "🔥 91% OFF | $ 165.990",
      "🎯 Paris",
      "👁 Precios Anteriores",
      "26/11/2026 - $ 1.900.990",
      "24/11/2026 - $ 1.615.840",
    ].join("\n");
    const r = score(text);
    expect(r.score).toBeLessThan(HOT_LEVELS[3].minScore);
    expect(r.reasons.join()).toMatch(/dudoso/);
  });
  it("errores de precio reales siguen destacando", () => {
    expect(score("🐰#Tottus Dscto. 89% MATTEL GAMES Uno Juego De Cartas $5.490 ->  $597 (89%)").score).toBeGreaterThanOrEqual(HOT_LEVELS[2].minScore);
    expect(score("Dscto. 99% Trial Camisa Hombre Formal $48.990 -> $25 (99%)").score).toBeGreaterThanOrEqual(HOT_LEVELS[2].minScore);
    expect(score("Bolso Deportivo Sparta 🔥 80% OFF (67% Real) | $ 15.990 Precios Anteriores $ 47.990").reasons.join()).not.toMatch(/dudoso/);
  });
  it("tecnología cara con descuento moderado no se marca", () => {
    expect(score("Notebook Lenovo 60% OFF $1.299.990 -> $519.990").reasons.join()).not.toMatch(/dudoso/);
  });
});

describe("conversación sobre medios de pago", () => {
  it("hablar de la tarjeta no es conversación sobre un producto", () => {
    const at = (m: number) => new Date(Date.UTC(2026, 10, 27, 12, m));
    const texts = [
      "alguien sabe cuánto cuesta la mantención de la tarjeta Mach crédito?",
      "Luego de agregar al carro agregas la tarjeta y te tiene que aparecer 40% con tope 20 mil",
      "la tarjeta no cobra mantención",
      "yo pagué con la tarjeta y me salió",
      "la tarjeta mach es buena",
    ];
    const buzz = chatBuzz(texts.map((text, i) => ({ id: i + 1, text, postedAt: at(i) })));
    expect([...buzz.values()].some((b) => b.word.startsWith("tarjeta"))).toBe(false);
  });
});

describe("productos genéricos", () => {
  const text = "🅱️ Rank 💥 Lider ⚠️ Genérico Mousepad Gamer Fantech Mpr800s Rgb Sakura Edition 78x30 Cm. 🔎 | 🦈 \nVendedor X\n\n$256.990 -> $60.990 (76,27%)\nPrecio histórico 📉\n03/08/2026 $127.990\n01/06/2026 $256.990";
  const today = new Date("2026-12-27T12:00:00Z");
  it("su propio historial no lo convierte en oferta (caso real: mousepad a $60.990)", () => {
    const r = hotScore({ text, prices: [256990, 60990], discountPct: 76, flags: [], hasLink: true, today });
    expect(r.score).toBeLessThan(4);
    expect(r.reasons.join()).toContain("genérico");
    // El mismo mensaje con marca sí destaca.
    expect(hotScore({ text: text.replace("Genérico ", ""), prices: [256990, 60990], discountPct: 76, flags: [], hasLink: true, today }).score).toBeGreaterThanOrEqual(5);
  });
  it("casi regalado sí vale, y nombrar «genérico» en otra parte no basta", () => {
    expect(hotScore({ text: "Genérico Cable USB C\n$9.990 -> $590", prices: [9990, 590], discountPct: 94, flags: [], hasLink: true }).score).toBeGreaterThanOrEqual(5);
    expect(isGeneric("Omeprazol 20 mg, es un genérico")).toBe(false);
    expect(isGeneric("🔥 GENERICO Tetera 1.7 L")).toBe(true);
    expect(isGeneric("#Lider\nGenérico Tetera")).toBe(true);
    expect(isGeneric("Remedios (genéricos) con 20%")).toBe(false);
  });
});

describe("televisor a $1 (caso real, 2026-12-29)", () => {
  const text = '🤖 🐰#Falabella ✨💰 Dscto. 99%\nLED LG 65" UHD 65UA8050 / Ultra HD 4K / Smart TV | 🔍\n\n$439.990 ->  $1 (99%) \n\nHistorial 📊 \n$439.990 - 20/12/2026\n$449.990 - 28/11/2026\n\nVER PRODUCTO 👀';
  const a = analyzeDealText(text);
  const today = new Date("2026-12-29T15:00:00Z");
  const input = { text, prices: a.prices, discountPct: a.discountPct, flags: a.flags, hasLink: true, today };
  it("lee $1 y lo destaca con holgura", () => {
    expect(a.prices).toEqual([439990, 1, 449990]);
    expect(dealCard({ text })).toMatchObject({ now: 1, before: 439990, pct: 99 });
    const r = hotScore(input);
    // Con los gustos en contra (−8 como máximo) sigue sobre el umbral.
    expect(r.score - 8).toBeGreaterThanOrEqual(HOT_LEVELS[2].minScore);
    expect(r.reasons[0]).toContain("error de precio");
  });
  it("otras formas de decirlo", () => {
    expect(analyzeDealText("Smart TV Samsung a $1 en Paris").prices).toEqual([1]);
    expect(analyzeDealText("tele por 1 peso, corran").prices).toEqual([1]);
    expect(analyzeDealText("de $299.990 a un peso").prices).toEqual([299990, 1]);
  });
  it.each(["cupón de $10 mil", "a $5 lucas", "a $20 x cuota", "despacho desde $2.990", "100 pesos menos", "a $15% off", "pagas a $3 cuotas"])("no inventa precios: «%s»", (t) =>
    expect(analyzeDealText(t).prices.every((p) => p >= 100)).toBe(true),
  );
  it("una cosa chica a $39 no es noticia", () => {
    const t = "🔥 Rank 💥 Cable USB corto. 🔎\n$3.790 -> $39 (98,97%)\nPrecio histórico 📉\n20/12/2026 $3.790\n01/11/2026 $3.790";
    const b = analyzeDealText(t);
    expect(hotScore({ text: t, prices: b.prices, discountPct: b.discountPct, flags: b.flags, hasLink: true, today }).score).toBeLessThan(4);
  });
});
