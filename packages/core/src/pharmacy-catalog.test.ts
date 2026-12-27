import { describe, expect, it } from "vitest";
import { compareMedicines } from "./pharmacy";
import { CATALOG_PHARMACIES, ldScripts, medicineEntries, productSitemaps, readProductPage, salcobrandPrices, salcobrandPrograms, titleFromProductUrl, withMekiDeal } from "./pharmacy-catalog";

const [cv, sb, mk] = CATALOG_PHARMACIES as [(typeof CATALOG_PHARMACIES)[0], (typeof CATALOG_PHARMACIES)[0], (typeof CATALOG_PHARMACIES)[0]];
const map = (...urls: string[]) => urls.map((u) => `<url><loc>${u}</loc></url>`).join("\n");

// Formatos reales, leídos el 25/12/2026.
const CV_URL = "https://www.cruzverde.cl/simperten-d-losartan-50-mg-30-comprimidos-recubierto/1417.html";
const CV_LD = JSON.stringify({ "@type": "Product", productID: "1417", name: "Simperten-D Losartan 50 mg 30 Comprimidos Recubierto", brand: "LABORATORIO CHILE", image: "https://beta.cruzverde.cl/x.jpg", offers: [{ "@type": "Offer", price: "27.351", availability: "https://schema.org/InStock" }] });
const SB_URL = "https://salcobrand.cl/products/cozaar-r-losartan-100mg-30-comprimidos-recubiertos";
const SB_HTML = `<script type="application/ld+json">${JSON.stringify({
  "@graph": [
    { "@type": ["Product", "Drug"], "@id": `${SB_URL}#product`, name: "Cozaar (R) Losartán 100mg 30 Comprimidos Recubiertos", offers: { "@id": `${SB_URL}#offer` }, brand: { name: "Cozaar" }, description: "Principio Activo: Losartán Potásico / Forma Farmacéutica: Comprimidos" },
    { "@type": "Offer", "@id": `${SB_URL}#offer`, price: "26459", availability: "https://schema.org/InStock" },
  ],
})}</script><div id="product-price"><p><span>$1.167</span></p><span class="display-price">$37.799</span><span class="display-price">$26.459</span></div>`;
const MK_URL = "https://farmaciameki.cl/producto/losartan-potasico-100-mg-neoethicals-cenabast";
const MK_LD = JSON.stringify({ "@type": "Product", name: "Losartan Potasico CENABAST 100 mg", description: "30 Comprimidos recubiertos • Losartan • Neoethicals", brand: { name: "Neoethicals" }, offers: { price: "1674", availability: "https://schema.org/InStock" } });

describe("mapas de productos", () => {
  it("solo mapas de productos del mismo sitio", () => {
    expect(productSitemaps(cv, map("https://www.cruzverde.cl/sitemap_0-product.xml", "https://www.cruzverde.cl/sitemap_3-image.xml", "https://otro.cl/sitemap_1-product.xml"))).toEqual(["https://www.cruzverde.cl/sitemap_0-product.xml"]);
  });
  it("se queda con los remedios", () => {
    expect(titleFromProductUrl(CV_URL)).toBe("simperten d losartan 50 mg 30 comprimidos recubierto");
    const got = medicineEntries(cv, map(CV_URL, "https://www.cruzverde.cl/labial-mate-rojo/99.html", "https://www.cruzverde.cl/folifer-fumarato-ferroso-330-mg-30-capsulas/5.html", "https://evil.cl/losartan-50-mg-30-comprimidos/1.html"));
    expect(got.map((e) => [e.title.split(" ")[0], e.common])).toEqual([["simperten", true], ["folifer", false]]);
    expect(medicineEntries(mk, map(MK_URL, "https://farmaciameki.cl/producto/jeringa-ultra-fine-50-ui-31-g", "https://farmaciameki.cl/producto/alopurinol-300-mg-mintlab-1a2b"))).toHaveLength(2);
  });
  it("también los que la dirección no dice bien: colirios, cremas con receta y marcas", () => {
    const cvUrl = (slug: string) => `https://www.cruzverde.cl/${slug}/1.html`;
    const names = (urls: string[], p = cv, brands?: Set<string>) => medicineEntries(p, map(...urls), brands).map((e) => e.title);
    expect(names([cvUrl("flumetol-nf-01-supension-oftalmica-5-ml"), cvUrl("naratriptan-x-10"), cvUrl("simparica-para-perros-1-comprimido"), cvUrl("gel-facial-niacinamida-60-capsulas"), cvUrl("chocolate-negro-75-gr")])).toEqual([
      "flumetol nf 01 supension oftalmica 5 ml",
      "naratriptan x 10",
    ]);
    const mkUrl = (slug: string) => `https://farmaciameki.cl/producto/${slug}`;
    expect(names([mkUrl("flumetol-nf-ofteno-01-percent-sophia-1b9b")], mk)).toHaveLength(1);
    // Una marca que ya se conoce por otra farmacia basta, salvo que la palabra encabece muchas otras cosas.
    expect(names([mkUrl("doximicin-drag-pharma-18b5")], mk)).toEqual([]);
    expect(names([mkUrl("doximicin-drag-pharma-18b5")], mk, new Set(["doximicin"]))).toHaveLength(1);
    expect(names(Array.from({ length: 8 }, (_, i) => mkUrl(`crema-nutritiva-${i}`)), mk, new Set(["crema"]))).toEqual([]);
  });
});

describe("fichas", () => {
  it("compara un colirio aunque Meki no escriba los ml", () => {
    const offer = (storeId: string, title: string, priceNormal: number) => ({ store: storeId, offers: [{ storeId, title, priceNormal, url: `https://${storeId}.cl/x`, stockStatus: "in_stock" as const }] });
    const got = compareMedicines("flumetol", [offer("meki", "Flumetol Nf Ofteno 0,1 % 5 Suspensión oftálmica", 21253), offer("farmex", "Flumetol NF Suspensión Oftálmica 0,1 % x 5 mL", 25890), offer("eco", "Flumetol NF ofteno 5 ml (Sophia)", 24000)]);
    expect(got.groups).toHaveLength(1);
    expect(got.groups[0]!.rows.map((r) => [r.store, r.med.amount, r.med.unit])).toEqual([["meki", 5, "ml"], ["farmex", 5, "ml"]]);
    expect(got.loose.map((r) => r.store)).toEqual(["eco"]);
  });
  it("Cruz Verde: punto de miles, precio de lista y precio con convenio aparte", () => {
    expect(readProductPage(cv, CV_URL, [CV_LD], [30390, 27351, 19753])).toMatchObject({ priceNormal: 30390, priceOffer: 27351, priceCard: 19753, stockStatus: "in_stock", brand: "LABORATORIO CHILE" });
    // Sin precios a la vista, o con los de otro producto: solo el publicado.
    for (const prices of [[], [30000, 20000]]) expect(readProductPage(cv, CV_URL, [CV_LD], prices)).toMatchObject({ priceNormal: 27351, priceOffer: undefined, priceCard: undefined });
  });
  it("Salcobrand: la oferta va en otro nodo, y no toma el precio por comprimido", () => {
    expect(salcobrandPrices(SB_HTML)).toEqual([37799, 26459]);
    expect(salcobrandPrograms(`<div class="product-fonasa"><img></div> "medicamentos","misalcobrand"`)).toEqual(["fonasa", "misalcobrand"]);
    expect(salcobrandPrograms(`<a href="/t/fonasa">Fonasa</a>`)).toEqual([]);
    expect(readProductPage(sb, SB_URL, ldScripts(SB_HTML), salcobrandPrices(SB_HTML))).toMatchObject({ priceNormal: 37799, priceOffer: 26459, priceCard: undefined, active: "Losartán Potásico" });
  });
  it("Meki: la presentación viene en la descripción", () => {
    expect(readProductPage(mk, MK_URL, [MK_LD])).toMatchObject({ title: "Losartan Potasico CENABAST 100 mg 30 Comprimidos recubiertos", priceNormal: 1674, active: "Losartan" });
  });
  it("Meki: el convenio de laboratorio es para todos y cuenta como precio", () => {
    const ld = JSON.stringify({ "@type": "Product", name: "Alexia Forte 180 mg", description: "30 Comprimidos recubiertos • Fexofenadina • Saval", offers: { price: "18895", availability: "https://schema.org/InStock" } });
    const offer = readProductPage(mk, MK_URL, [ld])!;
    const data = String.raw`\"benefitPrice\":{\"__typename\":\"BenefitPrice\",\"brand\":\"Saval\",\"discount\":4000}`;
    const got = withMekiDeal(`<span>$14.895</span><span>$18.895</span>${data}`, offer);
    expect(got).toMatchObject({ priceNormal: 18895, priceOffer: 14895, programs: ["laboratorio"] });
    const row = compareMedicines("alexia forte", [{ store: "Meki", offers: [got] }]).groups[0]!.rows[0]!;
    expect([row.price, row.perUnit]).toEqual([14895, 496.5]);
    // Sin convenio, o si la ficha no muestra ese precio, queda el publicado.
    for (const html of [`<span>$18.895</span>${data}`, String.raw`<span>$14.895</span>\"benefitPrice\":null,\"x\":{\"discount\":4000}`]) expect(withMekiDeal(html, offer)).toEqual(offer);
  });
  it("sin precio o con datos rotos no inventa", () => {
    expect(readProductPage(mk, MK_URL, ["{roto", JSON.stringify({ "@type": "Product", name: "X", offers: { price: "0" } })])).toBeUndefined();
    expect(readProductPage(mk, MK_URL, [])).toBeUndefined();
  });
  it("las tres se comparan juntas en la misma dosis", () => {
    const sbOffer = readProductPage(sb, SB_URL, ldScripts(SB_HTML), salcobrandPrices(SB_HTML))!;
    const mkOffer = readProductPage(mk, MK_URL, [MK_LD])!;
    const r = compareMedicines("losartan 100 mg", [{ store: "Salcobrand", offers: [sbOffer] }, { store: "Meki", offers: [mkOffer] }]);
    expect(r.groups).toHaveLength(1);
    expect(r.groups[0]!.rows.map((x) => [x.store, x.price, x.med.amount])).toEqual([["Meki", 1674, 30], ["Salcobrand", 26459, 30]]);
  });
});
