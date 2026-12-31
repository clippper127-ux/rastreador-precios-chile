import { describe, expect, it } from "vitest";
import {
  HUNT_ANGLES,
  chileToday,
  huntPrompt,
  huntTarget,
  mergeHunt,
  normalizeCode,
  parseHuntAnswer,
  type HuntCandidate,
  isStaleCoupon,
  type HuntItem,
} from "./coupon-hunt";

const TODAY = "2026-12-19";

describe("normalizeCode", () => {
  it("acepta códigos y limpia comillas", () => {
    expect(normalizeCode(' "navidad15" ')).toBe("NAVIDAD15");
    expect(normalizeCode("ENVIO-GRATIS")).toBe("ENVIO-GRATIS");
  });
  it("rechaza lo que no es un código", () => {
    expect(normalizeCode("CUPON")).toBeUndefined();
    expect(normalizeCode("12345")).toBeUndefined();
    expect(normalizeCode("XXXXX")).toBeUndefined();
    expect(normalizeCode("dos palabras")).toBeUndefined();
    expect(normalizeCode(null)).toBeUndefined();
  });
});

describe("parseHuntAnswer", () => {
  const answer = {
    cupones: [
      { codigo: "PARIS10", tienda: "Paris", beneficio: "10% off", cita: "Usa el código PARIS10 en paris.cl", publicado: "2026-12-17", url: "https://paris.cl/bases", funciona: null },
      // inventado: el código no aparece en la cita
      { codigo: "FALSO99", tienda: "Paris", cita: "Descuentos en Paris", publicado: "2026-12-18" },
      // fecha futura: se ignora la fecha
      { codigo: "NAVI20", cita: "código navi20 para navidad", publicado: "2027-01-01", funciona: true },
    ],
  };
  it("solo acepta códigos que aparecen en la cita", () => {
    const r = parseHuntAnswer(answer, "oficial", TODAY, { defaultStore: "Paris" });
    expect(r.map((c) => c.code)).toEqual(["PARIS10", "NAVI20"]);
    expect(r[1]!.source.date).toBeUndefined();
    expect(r[1]!.store).toBe("Paris");
    expect(r[1]!.source.works).toBe(true);
  });
  it("acepta el código si está en el texto de una página que la IA abrió", () => {
    const r = parseHuntAnswer({ cupones: [{ codigo: "FALSO99", cita: "" }] }, "web", TODAY, { pages: [{ url: "https://x.cl", content: "cupón FALSO99 válido" }] });
    expect(r).toHaveLength(1);
  });
  it("tolera respuestas sin la forma esperada", () => {
    expect(parseHuntAnswer(null, "web", TODAY)).toEqual([]);
    expect(parseHuntAnswer({ cupones: "nada" }, "web", TODAY)).toEqual([]);
  });
});

const cand = (code: string, over: Partial<HuntCandidate["source"]> = {}, extra: Partial<HuntCandidate> = {}): HuntCandidate => ({
  code,
  store: "Paris",
  ...extra,
  source: { kind: "web", title: "sitio", works: null, ...over },
});

describe("mergeHunt", () => {
  it("junta el mismo código de varias fuentes y le sube la confianza", () => {
    const r = mergeHunt(
      [
        cand("PARIS10", { kind: "oficial", title: "Paris", url: "https://paris.cl/a", date: "2026-12-18" }),
        cand("PARIS10", { kind: "foro", title: "Reddit", url: "https://reddit.com/r/chile/1", date: "2026-12-19", works: true }),
        cand("PARIS10", { kind: "redes", title: "Instagram", url: "https://instagram.com/p/1", date: "2026-12-16" }, { store: undefined }),
      ],
      TODAY,
    );
    expect(r).toHaveLength(1);
    expect(r[0]!.sources).toHaveLength(3);
    expect(r[0]!.status).toBe("vigente");
    expect(r[0]!.confidence).toBe("alta");
    expect(r[0]!.lastSeen).toBe("2026-12-19");
  });

  it("marca vencido lo que ya venció o lo que la gente dice que no funciona", () => {
    const r = mergeHunt(
      [
        cand("VIEJO5", { date: "2026-12-10" }, { validUntil: "2026-12-15" }),
        cand("MUERTO", { title: "a", date: "2026-12-10", works: true }),
        cand("MUERTO", { title: "b", url: "https://b.cl", date: "2026-12-18", works: false }),
        cand("BUENO", { kind: "oficial", date: "2026-12-19" }, { validUntil: "2026-12-31" }),
      ],
      TODAY,
    );
    const by = Object.fromEntries(r.map((c) => [c.code, c]));
    expect(by.VIEJO5!.status).toBe("vencido");
    expect(by.MUERTO!.status).toBe("vencido");
    expect(by.BUENO!.status).toBe("vigente");
    expect(r[0]!.code).toBe("BUENO");
  });

  it("desconfía de lo que solo aparece en sitios de cupones sin fecha", () => {
    const [c] = mergeHunt([cand("CUPONSITE", { kind: "sitio-cupones" })], TODAY);
    expect(c!.status).toBe("dudoso");
    expect(c!.confidence).toBe("baja");
  });

  it("no junta el mismo código de tiendas distintas", () => {
    const r = mergeHunt([cand("ENVIOGRATIS", {}, { store: "Paris" }), cand("ENVIOGRATIS", {}, { store: "Ripley" })], TODAY);
    expect(r).toHaveLength(2);
  });
});

describe("prompts", () => {
  it("cada frente nombra la tienda y pide JSON", () => {
    const t = huntTarget("Paris", "zapatillas");
    for (const a of HUNT_ANGLES) {
      const p = huntPrompt(a, t, TODAY);
      expect(p).toContain('"Paris"');
      expect(p).toContain("zapatillas");
      expect(p).toContain('"cupones"');
    }
  });
  it("fecha de Chile", () => {
    expect(chileToday(new Date("2026-12-19T02:00:00Z"))).toBe("2026-12-18");
  });
});

describe("kindFromUrl", () => {
  it("reconoce foros, redes y Telegram por el link", async () => {
    const { kindFromUrl } = await import("./coupon-hunt");
    expect(kindFromUrl("https://www.reddit.com/r/chile/x", "oficial")).toBe("foro");
    expect(kindFromUrl("https://www.instagram.com/p/1", "web")).toBe("redes");
    expect(kindFromUrl("https://t.me/s/ofertas/12", "web")).toBe("telegram");
    expect(kindFromUrl("https://www.paris.cl/bases", "oficial")).toBe("oficial");
    expect(kindFromUrl(undefined, "banco")).toBe("banco");
  });
});

describe("fuentes repetidas", () => {
  it("el mismo link visto desde varios frentes cuenta una vez", () => {
    const [c] = mergeHunt(
      [
        cand("PARIS15", { kind: "oficial", url: "https://www.paris.cl/bases", date: "2026-12-18" }),
        cand("PARIS15", { kind: "foro", url: "https://paris.cl/bases", date: "2026-12-18" }),
        cand("PARIS15", { kind: "telegram", url: "https://t.me/canal1/5", date: "2026-12-18" }),
        cand("PARIS15", { kind: "telegram", url: "https://t.me/canal2/9", date: "2026-12-18" }),
      ],
      TODAY,
    );
    expect(c!.sources.map((s) => s.kind).sort()).toEqual(["oficial", "telegram", "telegram"]);
  });
  it("el dominio de la tienda es fuente oficial", () => {
    const r = parseHuntAnswer({ cupones: [{ codigo: "PARIS15", cita: "PARIS15", url: "https://www.paris.cl/x" }] }, "foro", TODAY, { defaultStore: "Paris" });
    expect(r[0]!.source.kind).toBe("oficial");
  });
});

describe("campañas con tarjetas y bancos", () => {
  it("acepta campañas cuya cita nombra el banco y un beneficio", async () => {
    const { parsePromoAnswer } = await import("./coupon-hunt");
    const r = parsePromoAnswer(
      {
        campanas: [
          { banco: "Banco Santander", tienda: "Paris", beneficio: "20% de descuento", cita: "20% dcto. pagando con tarjetas Santander en Paris", vence: "2026-12-24", url: "https://banco.santander.cl/beneficios/paris" },
          // inventada: la cita no nombra al banco
          { banco: "BCI", tienda: "Paris", beneficio: "30% off", cita: "30% en Paris este fin de semana" },
          // sin número
          { banco: "Mach", beneficio: "descuento", cita: "Descuento con Mach" },
        ],
      },
      "banco",
      TODAY,
    );
    expect(r).toHaveLength(1);
    expect(r[0]!.bank).toBe("Santander");
    expect(r[0]!.validUntil).toBe("2026-12-24");
  });

  it("junta la misma campaña de varias fuentes y calcula su vigencia", async () => {
    const { mergePromos } = await import("./coupon-hunt");
    const promo = (over: object) => ({
      type: "campana" as const,
      bank: "Santander",
      store: "Paris",
      benefit: "20% de descuento",
      source: { kind: "banco" as const, title: "Santander", url: "https://banco.santander.cl/x", date: "2026-12-18", works: null },
      ...over,
    });
    const r = mergePromos(
      [
        promo({ validUntil: "2026-12-24" }),
        promo({ benefit: "20% dcto con tarjetas", source: { kind: "redes", title: "IG", url: "https://instagram.com/paris", date: "2026-12-19", works: null } }),
        promo({ bank: "BCI", benefit: "6 cuotas sin interés", validFrom: "2026-12-26", source: { kind: "web", title: "x", works: null } }),
        promo({ bank: "Tenpo", benefit: "10% cashback", validUntil: "2026-12-01", source: { kind: "web", title: "y", works: null } }),
        cand("NOESPROMO"),
      ],
      TODAY,
    );
    expect(r.map((p) => `${p.bank}:${p.status}`)).toEqual(["Santander:vigente", "BCI:proxima", "Tenpo:vencida"]);
    expect(r[0]!.sources).toHaveLength(2);
  });

  it("los dígitos sueltos no se muestran como campaña de la tienda buscada", async () => {
    const { looseBins, mergePromos } = await import("./coupon-hunt");
    const bin = (bins: string[], over: object = {}) => ({
      type: "campana" as const,
      bank: "BCI",
      bins,
      benefit: "Descuento bancario",
      source: { kind: "telegram" as const, title: "grupo", date: "2026-12-18", works: null },
      ...over,
    });
    const items = [
      // Guardado antes del arreglo: decía "en palumbo" y usaba la pregunta como descuento.
      bin(["456780"], { store: "palumbo", benefit: "Alguien comparte sus 6 número s de bci para descuento :(" }),
      bin(["456781"], { loose: true, benefit: "40%", sharedFor: "Varsovienne" }),
      bin(["456782"], { bank: "Tarjetas por BIN" }),
      bin(["456783"], { store: "palumbo", benefit: "30% de descuento" }),
      bin(["456783"]),
    ];
    expect(mergePromos(items, TODAY).map((p) => p.bins)).toEqual([["456783"]]);
    expect(looseBins(items).map((g) => [g.bank, g.bins.map((b) => b.bin)])).toEqual([["BCI", ["456780", "456781"]], [undefined, ["456782"]]]);
    expect(looseBins(items)[0]!.bins[1]!.sharedFor).toBe("Varsovienne");
  });

  it("detecta campañas en mensajes del Radar sin IA", async () => {
    const { extractBankPromos } = await import("./coupon-hunt");
    expect(extractBankPromos("🔥 Paris: 25% dcto pagando con tarjeta CMR\nEnvío gratis")).toEqual([{ bank: "Banco Falabella / CMR", benefit: "🔥 Paris: 25% dcto pagando con tarjeta CMR" }]);
    expect(extractBankPromos("Zapatillas a $19.990")).toEqual([]);
  });

  it("el frente de campañas pide las dos listas", () => {
    const a = HUNT_ANGLES.find((x) => x.id === "beneficios")!;
    const p = huntPrompt(a, huntTarget("Paris"), TODAY);
    expect(p).toContain('"campanas"');
    expect(p).toContain('"cupones"');
    expect(p).toContain('}],"campanas":[{');
    expect(p.trimEnd().endsWith("}]}")).toBe(true);
  });
});

describe("cupones viejos", () => {
  const c = (code: string, date?: string, extra: object = {}): HuntItem => ({ code, store: "Paris", source: { kind: "telegram", title: "Canal", date, works: null }, ...extra }) as HuntItem;
  const today = "2026-12-31";
  it("de hace 15 días y sin vigencia no es vigente aunque salga en varias fuentes", () => {
    const [r] = mergeHunt([c("VIEJO15", "2026-12-16"), { ...c("VIEJO15", "2026-12-16"), source: { kind: "oficial", title: "Paris", url: "https://www.paris.cl/x", date: "2026-12-15", works: null } } as HuntItem], today);
    expect([r!.status, r!.confidence, isStaleCoupon(r!, today)]).toEqual(["dudoso", "baja", true]);
  });
  it("con vigencia escrita sigue valiendo; reciente también; sin fecha no", () => {
    const by = Object.fromEntries(mergeHunt([c("NAVIDAD", "2026-12-10", { validUntil: "2027-01-05" }), c("NUEVO", "2026-12-30"), c("SINFECHA")], today).map((x) => [x.code, isStaleCoupon(x, today)]));
    expect(by).toEqual({ NAVIDAD: false, NUEVO: false, SINFECHA: true });
  });
});
