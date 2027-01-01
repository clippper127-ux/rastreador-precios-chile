import { describe, expect, it } from "vitest";
import { dealCategories } from "./categories";
import { buildTaste, pickToTeach, tasteScore, tasteSummary } from "./taste";

const texts = (...t: string[]) => t.map((text) => ({ text }));
const shoes = texts("Zapatillas Vans Old Skool", "Botas Dr Martens cuero", "Sandalias Crocs mujer", "Pantuflas polar cuadros");
const beauty = texts("Labial Nars rojo", "Shampoo Pantene", "Perfume Armani hombre");

describe("ofertas para enseñar", () => {
  it("hasta 3 por categoría, intercaladas", () => {
    const got = pickToTeach([...shoes, ...beauty], buildTaste([], []));
    expect(got).toHaveLength(6);
    expect(got.slice(0, 2).map((g) => dealCategories(g.text)[0])).toEqual(["calzado", "belleza"]);
  });
  it("no repite productos parecidos ni muestra categorías bloqueadas", () => {
    expect(pickToTeach(texts("Zapatillas Vans Old Skool negras", "Vans Old Skool negras zapatillas hombre"), buildTaste([], []))).toHaveLength(1);
    expect(pickToTeach(shoes, buildTaste([], []), { skipCats: ["calzado"] })).toEqual([]);
  });
  it("lo que ya está claro queda al final y respeta el máximo", () => {
    const taste = buildTaste([{ text: "Zapatillas Nike", vote: -1 }, { text: "Botin cuero", vote: -1 }], []);
    const got = pickToTeach([...shoes, ...beauty], taste, { count: 4 });
    expect(got.map((g) => dealCategories(g.text)[0])).toEqual(["belleza", "perfumes", "belleza", "calzado"]);
  });
});

describe("lo aprendido", () => {
  const taste = buildTaste(
    [
      { text: "Zapatillas Nike", vote: 1 },
      { text: "Botin cuero", vote: 1 },
      { text: "Labial mate", vote: -1 },
      { text: "Shampoo", vote: -1 },
      { text: "Taladro", vote: -1 },
    ],
    [],
  );
  it("dice lo mismo que hace el puntaje", () => {
    const by = Object.fromEntries(tasteSummary(taste).map((c) => [c.cat, c.state]));
    expect(by).toEqual({ calzado: "more", belleza: "less", herramientas: "learning" });
    expect(tasteScore("Sandalias verano", taste).score).toBeGreaterThan(0);
    expect(tasteScore("Serum facial", taste).score).toBeLessThanOrEqual(-3);
  });
  it("sin votos no hay nada que mostrar", () => expect(tasteSummary(buildTaste([], ["PlayStation 5"]))).toEqual([]));
});

describe("categorías que faltaban (avisos reales de diciembre)", () => {
  it.each([
    ["Bastones De Caramelo Navideños ( Display Con 10 Un )", "navidad"],
    ["Acuenta Holiday Time Guirnalda 40 Luces Led Multicolor", "navidad"],
    ["Maison Alhambra 05 Domino Essence Edp 100ml Spray", "perfumes"],
    ["Maybelline Base Super Stay Flex Powder Tono 228", "belleza"],
    ["Enjuague Bucal Oralfresh Menta Fresca Zero Alcohol 250ml", "belleza"],
    ["Soundcore Audifono True Wireless Noise Cancelling", "tecnologia"],
    ["Generico Bisagras Bcda N°2 Genérico Par Sin Tornillos", "herramientas"],
    ["Mamut Remache Tipo Pop 4x6 Mm 1000 Unidades", "herramientas"],
    ["Cortinas Blackout 1 Casatua 2 Paños 132x240", "hogar"],
    ["Generico Moldes De Silicona De Números Del 0 Al 9", "hogar"],
    ["Grey Goose Vodka Premium 40° Botella", "supermercado"],
    ["Sr Suntour Tubo Suntour Shaft Auron 35", "deporte"],
    ["Figura Stumble Guys 12 Cm Con Accesorios", "juguetes"],
    ["BuscaLibre Zelá Brambillé Miradas Azucaradas", "libros"],
  ])("%s → %s", (text, cat) => expect(dealCategories(text)).toContain(cat));
});
