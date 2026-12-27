import { bestPriceNoCard, toCLP } from "./price";
import { classifyPriceCandidates, sanitizeCapture, type ExtensionStore, type PriceCandidate } from "./capture";
import { foldText } from "./search";
import { OPEN_SHOPS, parseWooSearch } from "./shop-search";
import type { AdapterContext } from "./adapter";
import type { SearchResult } from "./types";

/*
 * Comparador de remedios. Regla principal: ante la duda NO se comparan. Dos productos van juntos solo si tienen la
 * misma dosis, el mismo formato (un comprimido de liberación prolongada no es uno normal) y los mismos principios
 * activos que se pueden leer en el nombre. No es consejo médico: solo ordena precios.
 */

export interface MedicineOffer extends SearchResult {
  /** Principio activo que declara la farmacia, si lo hace. */
  active?: string;
  /** Convenios que marca la farmacia en la ficha. */
  programs?: string[];
}

export interface MedicineSource {
  id: string;
  name: string;
  searchUrl(query: string): string;
  search(query: string, ctx: AdapterContext): Promise<MedicineOffer[]>;
}

const textFrom = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
/** "Principio Activo: Paracetamol Registro ISP…" → "Paracetamol". */
export function activeFrom(description: string | undefined): string | undefined {
  const m = textFrom(description ?? "").match(/principios?\s+activos?\s*:?\s*([A-Za-zÁÉÍÓÚáéíóúñÑ][A-Za-zÁÉÍÓÚáéíóúñÑ ,/+-]{2,60})/i)?.[1];
  const name = m?.split(/\s(?=(?:registro|laboratorio|presentaci|contenido|dosis|forma|indicaci|concentraci|para|cada|es|bioequivalente|venta|condici|v[ií]a)\b)/i)[0]?.trim();
  return name && name.length >= 3 ? name : undefined;
}

interface ShopifyItem {
  title?: string;
  handle?: string;
  price?: string;
  compare_at_price_max?: string;
  available?: boolean;
  image?: string;
  body?: string;
  vendor?: string;
}

/** "2990.00" (Shopify) → 2990. */
const decimal = (s: string | number | undefined) => toCLP(s == null ? undefined : Number(s));

export function parsePharmacyShopify(json: string, id: string, origin: string): MedicineOffer[] {
  const list = (JSON.parse(json) as { resources?: { results?: { products?: ShopifyItem[] } } }).resources?.results?.products ?? [];
  return list.flatMap((p) => {
    const price = decimal(p.price);
    if (!p.title || !p.handle || !price) return [];
    const before = decimal(p.compare_at_price_max);
    const sale = before != null && before > price;
    return [
      {
        storeId: id,
        url: `${origin}/products/${p.handle}`,
        title: p.title.replace(/\s+/g, " ").trim(),
        brand: p.vendor,
        imageUrl: p.image?.startsWith("//") ? `https:${p.image}` : p.image,
        priceNormal: sale ? before : price,
        priceOffer: sale ? price : undefined,
        stockStatus: p.available === false ? ("out_of_stock" as const) : ("in_stock" as const),
        active: activeFrom(p.body),
      },
    ];
  });
}

interface VtexItem {
  productName?: string;
  brand?: string;
  link?: string;
  description?: string;
  items?: { images?: { imageUrl?: string }[]; sellers?: { commertialOffer?: { Price?: number; ListPrice?: number; AvailableQuantity?: number } }[] }[];
}

export function parsePharmacyVtex(json: string, id: string): MedicineOffer[] {
  const list = JSON.parse(json) as (VtexItem & Record<string, unknown>)[];
  return (Array.isArray(list) ? list : []).flatMap((p) => {
    const item = p.items?.[0];
    const offer = item?.sellers?.[0]?.commertialOffer;
    const price = toCLP(offer?.Price);
    if (!p.productName || !p.link?.startsWith("https://") || !price) return [];
    const before = toCLP(offer?.ListPrice);
    const sale = before != null && before > price;
    const declared = Object.entries(p).find(([k]) => /principio activo/i.test(k))?.[1];
    return [
      {
        storeId: id,
        url: p.link,
        title: p.productName.trim(),
        brand: p.brand,
        imageUrl: item?.images?.[0]?.imageUrl,
        priceNormal: sale ? before : price,
        priceOffer: sale ? price : undefined,
        stockStatus: offer?.AvailableQuantity === 0 ? ("out_of_stock" as const) : ("in_stock" as const),
        active: Array.isArray(declared) && typeof declared[0] === "string" ? declared[0] : activeFrom(p.description),
      },
    ];
  });
}

const jsonOf = async (res: Response): Promise<string> => {
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
};

const shopify = (host: string, name: string): MedicineSource => {
  const url = (q: string) => `https://${host}/search/suggest.json?q=${encodeURIComponent(q)}&resources[type]=product&resources[limit]=10`;
  return { id: `web:${host}`, name, searchUrl: url, search: async (q, ctx) => parsePharmacyShopify(await jsonOf(await ctx.fetch(url(q))), `web:${host}`, `https://${host}`) };
};

const ahumada = OPEN_SHOPS.find((s) => s.id === "web:farmaciasahumada.cl")!;
const ecoUrl = (q: string) => `https://www.ecofarmacias.cl/wp-json/wc/store/v1/products?search=${encodeURIComponent(q)}&per_page=30`;
const simiUrl = (q: string) => `https://www.drsimi.cl/api/catalog_system/pub/products/search?ft=${encodeURIComponent(q)}&_from=0&_to=29`;

/**
 * Farmacias con un buscador que deja consultar (su robots.txt lo permite). Cruz Verde y Novasalud prohíben el suyo y
 * Salcobrand no responde ahí: Cruz Verde, Salcobrand y Meki van por catálogo (pharmacy-catalog.ts).
 */
export const PHARMACIES: MedicineSource[] = [
  { id: ahumada.id, name: ahumada.name, searchUrl: ahumada.searchUrl, search: ahumada.search },
  shopify("farmex.cl", "Farmex"),
  { id: "web:ecofarmacias.cl", name: "EcoFarmacias", searchUrl: ecoUrl, search: async (q, ctx) => parseWooSearch(await jsonOf(await ctx.fetch(ecoUrl(q))), "web:ecofarmacias.cl") },
  { id: "web:drsimi.cl", name: "Dr. Simi", searchUrl: simiUrl, search: async (q, ctx) => parsePharmacyVtex(await jsonOf(await ctx.fetch(simiUrl(q))), "web:drsimi.cl") },
  shopify("farmaciaelquimico.cl", "El Químico"),
];

/**
 * Farmacias que no dejan consultar desde un servidor: la persona abre su página y la extensión lee lo que ve ahí.
 * No van en EXTENSION_STORES a propósito: así la extensión no manda a la app las fichas de remedios que visitas.
 */
export const VISIT_PHARMACIES: (ExtensionStore & { openUrl(query: string): string; searchByHand?: boolean })[] = (
  [
    ["cruzverde", "Cruz Verde", "cruzverde.cl", (q: string) => `https://www.cruzverde.cl/search?query=${encodeURIComponent(q)}`],
    ["salcobrand", "Salcobrand", "salcobrand.cl", (q: string) => `https://salcobrand.cl/search_result?query=${encodeURIComponent(q)}`],
    // Su buscador rechaza al servidor de la app, pero responde en el navegador de la persona.
    ["drsimi", "Dr. Simi", "drsimi.cl", (q: string) => `https://www.drsimi.cl/${encodeURIComponent(q)}?_q=${encodeURIComponent(q)}&map=ft`],
    // No se conoce la dirección de su buscador: se abre la portada y la persona busca ahí.
    ["novasalud", "Novasalud", "novasalud.cl", () => "https://www.novasalud.cl/"],
  ] as const
).map(([id, name, domain, openUrl]) => ({
  id,
  name,
  domain,
  // Ficha: un nombre con tres o más palabras unidas por guiones ("/products/losartan-b-50mg-30-comprimidos").
  productPath: /[a-z0-9%]+(?:-[a-z0-9%.]+){2,}/i,
  cardName: "precio club o convenio",
  ownSellers: /./,
  openUrl: (q: string) => `${openUrl(q)}#rq=${encodeURIComponent(q)}`,
  ...(id === "novasalud" && { searchByHand: true }),
}));

export function visitPharmacyForUrl(url: string) {
  if (!URL.canParse(url)) return undefined;
  const host = new URL(url).hostname.toLowerCase();
  return VISIT_PHARMACIES.find((p) => host === p.domain || host.endsWith(`.${p.domain}`));
}

/** Precios de una tarjeta de farmacia: sin el precio por comprimido y con el de club o convenio aparte. */
export function pharmacyPrices(cands: PriceCandidate[]) {
  const top = Math.max(0, ...cands.map((c) => c.value));
  const box = cands.filter((c) => c.value >= top * 0.15 && !/(?:por|x|c\/)\s*(?:comprimido|c[aá]psula|unidad|gramo|ml|u\b)|fraccionad|unidad de medida/i.test(c.label));
  // `cardHint` mira también las clases de la página, y ahí "card" suele ser la ficha del producto: vale solo el texto.
  return classifyPriceCandidates(box.map((c) => ({ ...c, cardHint: /club|convenio|socio|sbpay|fonasa|isapre/i.test(c.label) })));
}

/** Valida lo que entrega la extensión y deja solo lo que nombra el remedio buscado. */
export function offersFromPage(pharmacyId: string, query: string, results: unknown): MedicineOffer[] {
  const p = VISIT_PHARMACIES.find((x) => x.id === pharmacyId);
  const words = medicineWords(query);
  if (!p || !words.length || !Array.isArray(results)) return [];
  return results.slice(0, 60).flatMap((r): MedicineOffer[] => {
    const c = sanitizeCapture(r);
    if (!c || visitPharmacyForUrl(c.url)?.id !== p.id || !words.some((w) => foldText(c.title).includes(w.length > 5 ? w.slice(0, -1) : w))) return [];
    // La captura quita el "www", y sin él Dr. Simi manda a su portada en vez de la ficha.
    const url = new URL(c.url);
    if (url.hostname === p.domain) url.hostname = new URL(p.openUrl("")).hostname;
    return [{ ...c, url: url.toString(), storeId: p.id }];
  });
}

// ─── Leer el nombre ──────────────────────────────────────────────────────────

const FORMS: [string, RegExp][] = [
  ["inhalador", /\binhal\w*|\baerosol|\bpuff|\bdosis inhal/],
  ["parche", /\bparches?\b/],
  ["supositorio", /\bsupositorios?\b/],
  ["óvulo", /\bovulos?\b/],
  ["ampolla", /\bampollas?\b|\binyectable|\bjeringa|\bfrasco ampolla/],
  ["colirio", /\bcolirio|\boftalmic\w*|\bofteno\b/],
  ["gotas", /\bgotas\b/],
  ["crema", /\bcrema\b|\bunguento|\bpomada/],
  ["gel", /\bgel\b/],
  ["sobre", /\bsobres?\b|\bsachets?\b/],
  ["cápsula", /\bcapsulas?\b|\bcaps?\b\.?/],
  ["jarabe", /\bjarabe|\bsuspension|\bsolucion|\bsol\b|\bsusp\b/],
  ["comprimido", /\bcomprimidos?\b|\bcomp?\b\.?|\btabletas?\b|\btab\b|\bgrageas?\b/],
];
/** Cambian cómo actúa el remedio: nunca se comparan entre sí. */
const VARIANTS: [string, RegExp][] = [
  ["liberación prolongada", /liberacion (?:prolongada|modificada|controlada|extendida|sostenida)|\bl\.?\s?p\b|\b(?:xr|sr|er|mr|cr|xl|od|retard|oros)\b/],
  ["sublingual", /\bsublingual/],
  ["efervescente", /\befervescente/],
  ["masticable", /\bmasticable/],
  ["bucodispersable", /\b(?:buco|oro)?dispersable|\bflash\b/],
  ["pediátrico", /\bpediatric\w*|\binfantil|\bninos?\b|\bbebe/],
  ["forte", /\bforte\b/],
  ["compuesto", /\b(?:plus|compuesto|compuesta|duo|hct|hctz|cold|flu|noche|day|night|full|max|extra|migran\w*)\b|(?<=[a-z]) d(?= |$)/],
];
/** Principios activos comunes: si un nombre trae otro además del buscado, es una combinación. */
export const ACTIVES =
  "paracetamol ibuprofeno naproxeno ketoprofeno diclofenaco ketorolaco meloxicam celecoxib aspirina acetilsalicilico tramadol codeina cafeina pseudoefedrina clorfenamina fenilefrina losartan valsartan telmisartan candesartan irbesartan olmesartan enalapril lisinopril amlodipino nifedipino hidroclorotiazida furosemida espironolactona atenolol bisoprolol carvedilol propranolol metoprolol atorvastatina rosuvastatina simvastatina ezetimibe fenofibrato metformina glibenclamida glimepirida sitagliptina vildagliptina linagliptina empagliflozina dapagliflozina levotiroxina omeprazol esomeprazol lansoprazol pantoprazol famotidina domperidona sertralina escitalopram citalopram fluoxetina paroxetina venlafaxina desvenlafaxina duloxetina bupropion quetiapina olanzapina risperidona aripiprazol clonazepam alprazolam zopiclona eszopiclona melatonina lamotrigina levetiracetam valproico topiramato pregabalina gabapentina loratadina desloratadina cetirizina levocetirizina bilastina fexofenadina montelukast salbutamol budesonida fluticasona formoterol salmeterol prednisona betametasona dexametasona amoxicilina clavulanico azitromicina claritromicina ciprofloxacino levofloxacino cefadroxilo metronidazol fluconazol clotrimazol ketoconazol aciclovir valaciclovir sildenafil tadalafil finasterida dutasterida tamsulosina drospirenona etinilestradiol levonorgestrel dienogest alendronato colecalciferol clopidogrel rivaroxaban apixaban acenocumarol trimebutina simeticona loperamida bromhexina ambroxol acetilcisteina".split(
    " ",
  );

export interface Medicine {
  /** Dosis legible: "50 mg", "875 mg + 125 mg", "100 mg/ml". */
  dose?: string;
  form?: string;
  variants: string[];
  actives: string[];
  /** Cuántas unidades trae (comprimidos, sobres…) o ml/g de contenido. */
  amount?: number;
  unit?: string;
}

const num = (s: string) => Number(s.replace(",", "."));
/** Lleva todo a microgramos para comparar: 0,1 mg = 100 mcg; 1 g = 1000 mg. */
const TO_MCG: Record<string, number> = { mcg: 1, ug: 1, "µg": 1, mg: 1000, g: 1_000_000 };
const showMcg = (n: number) => (n >= 1000 ? `${Number((n / 1000).toFixed(3)).toLocaleString("es-CL")} mg` : `${n.toLocaleString("es-CL")} mcg`);
const SOLID = new Set(["comprimido", "cápsula", "sobre", "supositorio", "óvulo", "ampolla", "parche"]);

export function readMedicine(title: string, active?: string): Medicine {
  const t = ` ${foldText(title).replace(/μ|µ/g, "u").replace(/\bmicrogramos?\b/g, "mcg").replace(/\bmiligramos?\b/g, "mg").replace(/(\d)\s*(?:mgs|mgr)\b/g, "$1 mg")} `;
  const form = FORMS.find(([, re]) => re.test(t))?.[0];
  const variants = VARIANTS.filter(([, re]) => re.test(t)).map(([n]) => n);
  // En cápsulas (omeprazol) es lo normal y no siempre se dice; en comprimidos sí cambia el remedio.
  if (form === "comprimido" && /recubrimiento enterico|gastrorresistente|\benteric\w*/.test(t)) variants.push("recubrimiento entérico");
  const actives = ACTIVES.filter((a) => new RegExp(`\\b${a.slice(0, -1)}`).test(`${t.replace(/\bsin [a-z]+/g, " ")} ${foldText(active ?? "")}`));

  // "875/125 mg" → "875 mg 125 mg".
  let rest = t.replace(/(\d+(?:[.,]\d+)?)\s*\/\s*(\d+(?:[.,]\d+)?)\s*(mg|mcg)\b/g, "$1 $3 $2 $3");
  const doses: string[] = [];
  let total = "";
  // Concentración: "100 mg/ml", "250 mg/5 ml".
  rest = rest.replace(/(\d+(?:[.,]\d+)?)\s*(mg|mcg|ug|g)\s*\/\s*(\d+(?:[.,]\d+)?)?\s*(ml|g|dosis)\b/g, (_all, n: string, u: string, per: string | undefined, per2: string) => {
    doses.push(`${showMcg(Math.round((num(n) * TO_MCG[u]!) / (per ? num(per) : 1)))}/${per2}`);
    return " ";
  });
  rest = rest.replace(/(\d+(?:[.,]\d+)?)\s*(mg|mcg|ug)\b/g, (_all, n: string, u: string) => {
    doses.push(showMcg(Math.round(num(n) * TO_MCG[u]!)));
    return " ";
  });
  rest = rest.replace(/(\d+(?:[.,]\d+)?)\s*%/g, (_all, n: string) => {
    doses.push(`${num(n).toLocaleString("es-CL")} %`);
    return " ";
  });
  rest = rest.replace(/(\d+(?:[.,]\d+)?)\s*(?:ui|u\.i\.)\b/g, (_all, n: string) => {
    doses.push(`${num(n).toLocaleString("es-CL")} UI`);
    return " ";
  });
  // "1 g" es dosis en un comprimido, y contenido en una crema.
  if (form && SOLID.has(form) && !doses.length)
    rest = rest.replace(/(\d+(?:[.,]\d+)?)\s*g\b/g, (_all, n: string) => {
      doses.push(showMcg(num(n) * 1_000_000));
      return " ";
    });

  let amount: number | undefined;
  let unit: string | undefined;
  if (form && SOLID.has(form)) {
    const n = rest.match(/(\d+)\s*(?:comprimidos?|comp?\b|capsulas?|caps?\b|tabletas?|tab\b|grageas?|sobres?|sachets?|supositorios?|ovulos?|ampollas?|parches?|un\b|unidades)/)?.[1] ?? rest.match(/\bx\s*(\d+)\b/)?.[1] ?? rest.match(/\b(?:caja|envase)\s+(?:de\s+)?(\d+)\b/)?.[1];
    if (n && Number(n) > 0 && Number(n) <= 1000) {
      amount = Number(n);
      unit = form;
    }
  } else if (form === "inhalador") {
    const n = rest.match(/(\d+)\s*(?:dosis|puffs?|inhalaciones)/)?.[1];
    if (n) {
      amount = Number(n);
      unit = "dosis";
    }
  } else {
    const m = rest.match(/(\d+(?:[.,]\d+)?)\s*(ml|g|gr)\b/);
    if (m && num(m[1]!) > 0) {
      amount = num(m[1]!);
      unit = m[2] === "ml" ? "ml" : "g";
    }
    // Meki: "0,1 % 5 Suspensión oftálmica" son 5 ml.
    const drops = !m && form === "colirio" ? rest.match(/(?<![\d.,])(\d+(?:[.,]\d+)?)\s+(?:suspension|solucion)\s+oftalmica/)?.[1] : undefined;
    if (drops && num(drops) > 0 && num(drops) <= 30) {
      amount = num(drops);
      unit = "ml";
    }
  }
  total = [...doses].sort((a, b) => a.localeCompare(b, "es", { numeric: true })).join(" + ");
  return { dose: total || undefined, form, variants, actives, amount, unit };
}

// ─── Comparar ────────────────────────────────────────────────────────────────

export interface MedicineRow {
  offer: MedicineOffer;
  store: string;
  price: number;
  med: Medicine;
  /** Precio por comprimido, ml, dosis… */
  perUnit?: number;
}

export interface MedicineGroup {
  key: string;
  /** "Comprimido · 50 mg". */
  label: string;
  rows: MedicineRow[];
  stores: number;
}

export interface MedicineComparison {
  groups: MedicineGroup[];
  /** Les falta la dosis o el formato en el nombre: se muestran aparte, sin comparar. */
  loose: MedicineRow[];
  /** Principio activo más probable de lo buscado (para ver alternativas de otra marca). */
  active?: string;
}

const STOP = new Set("de del la el con para x por un una caja envase remedio remedios medicamento comprimidos comprimido capsulas capsula mg mcg ml g".split(" "));
export const medicineWords = (query: string) =>
  foldText(query)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !/\d/.test(w) && !STOP.has(w));

export function compareMedicines(query: string, found: { store: string; offers: MedicineOffer[] }[]): MedicineComparison {
  const words = medicineWords(query);
  const asked = readMedicine(query);
  // Al inicio de palabra: "omeprazol" no es "esomeprazol", ni "cetirizina" es "levocetirizina".
  const wanted = words.map((w) => new RegExp(`(?:^|[^a-z0-9])${w.length > 5 ? w.slice(0, -1) : w}`));
  const askedDoses = asked.dose?.split(" + ") ?? [];
  const doseOk = (dose: string | undefined) => {
    if (!askedDoses.length || dose === asked.dose) return true;
    // "amoxicilina clavulánico 875 mg" pide una combinación nombrando solo la dosis mayor.
    return asked.actives.length > 1 && !!dose && askedDoses.every((d) => dose.split(" + ").includes(d));
  };
  const rows = found.flatMap(({ store, offers }) =>
    offers.flatMap((offer): MedicineRow[] => {
      const price = bestPriceNoCard(offer);
      const text = foldText(`${offer.title} ${offer.active ?? ""} ${offer.brand ?? ""}`);
      // Una letra menos al final: "losartan" = "losartán", "omeprazole" = "omeprazol".
      if (!price || offer.stockStatus === "out_of_stock" || !words.length || !wanted.every((re) => re.test(text))) return [];
      // Precio de suscripción: no es lo que se paga en una compra suelta.
      if (/\bsusc\w*[- ]?\d|suscripcion/.test(text)) return [];
      const med = readMedicine(offer.title, offer.active);
      if (!doseOk(med.dose)) return [];
      return [{ offer, store, price, med, ...(med.amount && { perUnit: price / med.amount }) }];
    }),
  );
  // La misma farmacia a veces publica varias veces el mismo producto con otro precio: se deja el más alto, para no
  // prometer un precio que quizás tiene condiciones.
  const unique = new Map<string, MedicineRow>();
  for (const r of rows) {
    const key = `${r.store}|${foldText(r.offer.title).replace(/[^a-z0-9]+/g, " ").trim()}`;
    const seen = unique.get(key);
    if (!seen || seen.price < r.price) unique.set(key, r);
  }
  // El principio activo base: el que está en más resultados. Lo que traiga además otro, es una combinación aparte.
  const count = new Map<string, number>();
  for (const r of unique.values()) for (const a of r.med.actives) count.set(a, (count.get(a) ?? 0) + 1);
  const named = asked.actives[0];
  const base = named ?? [...count].sort((a, b) => b[1] - a[1])[0]?.[0];
  const groups = new Map<string, MedicineGroup>();
  const loose: MedicineRow[] = [];
  for (const r of unique.values()) {
    const { dose, form, variants, actives } = r.med;
    if (!dose || !form || !r.med.amount) {
      loose.push(r);
      continue;
    }
    const others = actives.filter((a) => a !== base);
    const key = [form, dose, ...variants, ...others].join("|");
    const label = [`${form.charAt(0).toUpperCase()}${form.slice(1)}`, dose, ...variants, others.length ? `con ${others.join(" y ")}` : ""].filter(Boolean).join(" · ");
    const g = groups.get(key) ?? { key, label, rows: [], stores: 0 };
    g.rows.push(r);
    groups.set(key, g);
  }
  const list = [...groups.values()];
  for (const g of list) {
    g.rows.sort((a, b) => a.perUnit! - b.perUnit!);
    g.stores = new Set(g.rows.map((r) => r.store)).size;
  }
  list.sort((a, b) => b.stores - a.stores || b.rows.length - a.rows.length || a.key.localeCompare(b.key));
  return { groups: list, loose: loose.sort((a, b) => a.price - b.price), ...(base && { active: base }) };
}

/** "30 comprimidos", "5 ml". */
export function sizeLabel(m: Medicine): string | undefined {
  if (!m.amount || !m.unit) return undefined;
  const plural = m.amount === 1 || /^(ml|g)$|s$/.test(m.unit) ? m.unit : `${m.unit}s`;
  return `${m.amount.toLocaleString("es-CL")} ${plural}`;
}

export interface SizeSplit {
  /** Tamaño que se compara ("30 comprimidos"). Falta si cada farmacia vende uno distinto. */
  size?: string;
  /** Una fila por farmacia, todas del mismo tamaño: el orden por caja y por comprimido es el mismo. */
  main: MedicineRow[];
  /** Farmacias que solo lo tienen en otro tamaño, una fila cada una. */
  others: MedicineRow[];
  rest: MedicineRow[];
  /** Otro tamaño que sale más barato por comprimido. */
  better?: MedicineRow;
}

/** Compara cajas del mismo tamaño: el que venden más farmacias. Las filas vienen ordenadas por precio de cada unidad. */
export function splitBySize(rows: MedicineRow[]): SizeSplit {
  const sizeOf = (r: MedicineRow) => `${r.med.amount} ${r.med.unit}`;
  const firstPerStore = (list: MedicineRow[]) => list.filter((r, i) => list.findIndex((x) => x.store === r.store) === i);
  const stores = new Map<string, Set<string>>();
  for (const r of rows) stores.set(sizeOf(r), (stores.get(sizeOf(r)) ?? new Set()).add(r.store));
  const [top] = [...stores].sort((a, b) => b[1].size - a[1].size);
  const total = new Set(rows.map((r) => r.store)).size;
  const common = top && (top[1].size > 1 || total === 1) ? top[0] : undefined;
  const main = firstPerStore(common ? rows.filter((r) => sizeOf(r) === common) : rows);
  const others = firstPerStore(rows.filter((r) => !main.some((m) => m.store === r.store)));
  const cheapest = rows[0];
  const better = common && cheapest && sizeOf(cheapest) !== common && cheapest.perUnit! < main[0]!.perUnit! * 0.95 ? cheapest : undefined;
  return { size: common && sizeLabel(main[0]!.med), main, others, rest: rows.filter((r) => !main.includes(r) && !others.includes(r)), better };
}

/** "$123 por comprimido". Con precios chicos se muestra un decimal. */
export function perUnitLabel(r: MedicineRow): string | undefined {
  if (!r.perUnit || !r.med.unit) return undefined;
  const n = r.perUnit < 10 ? r.perUnit.toLocaleString("es-CL", { maximumFractionDigits: 1 }) : Math.round(r.perUnit).toLocaleString("es-CL");
  return `$${n} por ${r.med.unit}`;
}
