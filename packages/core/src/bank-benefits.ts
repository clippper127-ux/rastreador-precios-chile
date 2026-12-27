import { bankName, chileToday, type HuntPromoCandidate, type HuntSource } from "./coupon-hunt";
import { foldText } from "./search";

/*
 * Descuentos con tarjeta desde las páginas públicas de beneficios de los bancos, al buscar una tienda (revisado el 2026-12-26):
 * - Se leen Banco Falabella, Itaú y Security: su robots.txt lo permite y la lista viene en la página.
 * - Banco de Chile, Santander, Scotiabank y BICE rechazan la lectura automática (no se elude); BCI y Ripley cargan
 *   la lista desde una API interna no documentada (no se usa). Para ellos queda encuentratudescuento.cl, que reúne lo que
 *   publica cada banco una vez al mes: su robots.txt permite las páginas públicas y sus condiciones no lo prohíben.
 */

export interface BenefitSource {
  /** Como sale en "Dónde buscamos". */
  label: string;
  /** Banco que publica la página; sin banco, junta lo de varios. */
  bank?: string;
  urls: (store: string) => string[];
  /** Lo que siempre trae la página: si falta, el banco la cambió y no se puede decir "no hay". */
  ready: RegExp;
  /** La página trae todos los beneficios del banco. */
  complete?: boolean;
  parse: (html: string, store: string, today: string) => HuntPromoCandidate[];
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const text = (html = "") =>
  html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#(x[\da-f]+|\d+);/gi, (_, n: string) => String.fromCodePoint(n[0]!.toLowerCase() === "x" ? parseInt(n.slice(1), 16) : Number(n)))
    .replace(/&(\w+);/g, (m, n: string) => ENTITIES[n] ?? m)
    .replace(/\s+/g, " ")
    .trim();

/** Palabras que no cambian de qué tienda se habla: "Farmacias Cruz Verde", "Palumbo Mallplaza", "Lipka - Mastercard". */
const GENERIC = /\b(farmacias?|tiendas?|supermercados?|peluquerias?|salones|mall ?plaza|online|store|chile|cl|com|mastercard|visa)\b/g;
const storeKey = (s: string) => {
  const f = foldText(s).replace(/[^a-z0-9]+/g, " ");
  return (f.replace(GENERIC, " ").trim() || f).replace(/\s/g, "");
};
/** El nombre tiene que ser el mismo: "Paris Texas" es un restaurante, no Paris. */
const isStore = (name: string, store: string) => !!storeKey(store) && storeKey(name) === storeKey(store);

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const iso = (y: number | string, m: number | string, d: number | string) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "Jueves" → "los jueves"; "Lunes a jueves" → "de lunes a jueves". */
function daysPhrase(days: string): string {
  const d = days.trim().toLowerCase();
  if (!/lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo|todos los d[ií]as/.test(d)) return "";
  if (/^(todos|los) /.test(d)) return d;
  return / a /.test(d) ? `de ${d}` : `los ${d}`;
}

/** "40% dto" + "Jueves" → "40% de descuento, los jueves". Sin un número (o "gratis") no dice nada: undefined. */
function benefitText(raw: string, days = ""): string | undefined {
  let t = raw.replace(/\$+/g, "$").replace(/\s+/g, " ").trim();
  // Canjear puntos no es un descuento.
  if (!/\d|gratis/i.test(t) || /puntos/i.test(t)) return undefined;
  t = t.replace(/\b(de )?(dto|dcto|descuento)\b\.?/gi, "de descuento").replace(/^adic\.? ?/i, "Adicional ").trim();
  if (/\d ?%$|^(hasta )?\$[\d.]+$/i.test(t)) t += " de descuento";
  const when = daysPhrase(days);
  return capital(t) + (when ? `, ${when}` : "");
}

function promo(o: { bank: string; store: string; benefit?: string; conditions: (string | undefined | false)[]; from?: string; until?: string; url: string; title: string; kind: "banco" | "sitio-cupones"; date?: string }): HuntPromoCandidate[] {
  if (!o.benefit) return [];
  return [
    {
      type: "campana",
      bank: bankName(o.bank),
      store: o.store,
      benefit: o.benefit,
      conditions: o.conditions.filter(Boolean).join(" · ") || undefined,
      validFrom: o.from,
      validUntil: o.until,
      source: { kind: o.kind, title: o.title, url: o.url, date: o.date, quote: `${o.store}: ${o.benefit}`, works: null },
    },
  ];
}

// ─── Banco Falabella: la lista completa viene dentro de la página, como JSON ─────────────────────

const chileDate = (d?: string) => (!d ? undefined : d.endsWith("Z") && !Number.isNaN(Date.parse(d)) ? chileToday(new Date(d)) : /^\d{4}-\d{2}-\d{2}/.test(d) ? d.slice(0, 10) : undefined);

export function parseFalabella(html: string, store: string, today: string): HuntPromoCandidate[] {
  const seen = new Set<string>();
  const out: HuntPromoCandidate[] = [];
  for (const block of html.replace(/\\"/g, '"').split('{"benefitCard":').slice(1)) {
    const field = (k: string) => {
      const v = block.match(new RegExp(`"${k}":"((?:[^"\\\\]|\\\\.)*)"`))?.[1];
      return v && !v.startsWith("$af") ? v.replace(/\\+u([\da-f]{4})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16))).trim() : undefined;
    };
    const list = (k: string) => [...(block.match(new RegExp(`"${k}":\\[([^\\]]*)\\]`))?.[1] ?? "").matchAll(/"([^"$]+)"/g)].map((m) => m[1]!);
    const name = field("commerceName");
    const link = field("linkUrl");
    if (!name || !link?.startsWith("/") || seen.has(link) || !isStore(name, store)) continue;
    seen.add(link);
    const until = chileDate(field("endDate") ?? field("limitDate"));
    const from = chileDate(field("initDate"));
    if (until && until < today) continue;
    const days = list("discountDays");
    const notes = field("bottomDiscountText") ?? "";
    // "Dcto" y "De Cashback" son parte del beneficio; "Sin Tope" es una condición.
    const more = /tope/i.test(notes) ? "" : notes;
    const mall = /mallplaza/i.test(`${field("description")} ${link}`) && !/mallplaza/i.test(name);
    out.push(
      ...promo({
        bank: "Banco Falabella",
        store: mall ? `${name} Mallplaza` : name,
        benefit: benefitText([field("topDiscountText"), field("centerDiscountText"), more].filter(Boolean).join(" "), days.length === 7 ? "Todos los días" : days.join(", ").replace(/, ([^,]*)$/, " y $1")),
        conditions: [field("description"), notes !== more && capital(notes.toLowerCase()), list("creditCards").join(", "), "Mira en su página qué incluye"],
        from: from && from > today ? from : undefined,
        until,
        url: `https://www.bancofalabella.cl${link}`,
        title: "Banco Falabella",
        kind: "banco",
        date: today,
      }),
    );
  }
  return out;
}

// ─── Itaú: una ficha por comercio; los días y el tope están en la página de cada uno ─────────────

export function parseItau(html: string, store: string, today: string): HuntPromoCandidate[] {
  const clean = html.replace(/<!--[\s\S]*?-->/g, " ");
  const seen = new Set<string>();
  return [...clean.matchAll(/<a href="(https:\/\/itaubeneficios\.cl\/[^"]+)"[^>]*class="[^"]*beneficio__item\b[^"]*"[\s\S]*?<\/a>/g)].flatMap(([card, url]) => {
    const name = text(card.match(/info-location__title">([\s\S]*?)<\/h2>/)?.[1]);
    if (!isStore(name, store) || seen.has(url!)) return [];
    seen.add(url!);
    return promo({
      bank: "Itaú",
      store: name,
      benefit: benefitText(text(card.match(/info-discount-(?:only|text)__info">([\s\S]*?)<\/p>/)?.[1])),
      conditions: [text(card.match(/info-location__details[^>]*>([\s\S]*?)<\/p>/)?.[1]).replace(" — ", " y "), "Mira en su página los días, el tope y si pide cupón"],
      url: url!,
      title: "Itaú Beneficios",
      kind: "banco",
      date: today,
    });
  });
}

// ─── Banco Security: su página de beneficios tiene buscador ──────────────────────────────────────

export function parseSecurity(html: string, store: string, today: string): HuntPromoCandidate[] {
  return [...html.matchAll(/<article\s+data-history-node-id="\d+">\s*<a href="(https:\/\/personas\.bancosecurity\.cl\/[^"]+)"[\s\S]*?<\/article>/g)].flatMap(([card, url]) => {
    const data = card.slice(card.indexOf("data-container"));
    const name = text(data.match(/>\s*<div>([\s\S]*?)<\/div>/)?.[1]);
    const label = text(card.match(/beneficio-label">([\s\S]*?)<\/span>/)?.[1]);
    if (!isStore(name, store) || /agotad/i.test(`${name} ${label}`)) return [];
    return promo({
      bank: "Security",
      store: name.replace(/\s*-\s*(mastercard|visa)$/i, ""),
      benefit: benefitText(label, text(data.match(/calendar-day"><\/i>([\s\S]*?)<\/div>/)?.[1])),
      conditions: [text(data.match(/description[^>]*>\s*<div>([\s\S]*?)<\/div>/)?.[1])],
      url: url!,
      title: "Banco Security",
      kind: "banco",
      date: today,
    });
  });
}

// ─── Encuentra Tu Descuento: lo que publican los demás bancos, cajas y municipios ────────────────

const ETD = "https://www.encuentratudescuento.cl";

/** "Vence 05/01" no trae el año: es el próximo, salvo que haya vencido hace poco. */
function expiry(chip: string | undefined, today: string): string | undefined {
  const [, d, m] = chip?.match(/(\d{1,2})\/(\d{1,2})/) ?? [];
  if (!d || !m) return undefined;
  const year = Number(today.slice(0, 4));
  const same = iso(year, m, d);
  return Date.parse(today) - Date.parse(same) > 180 * 86_400_000 ? iso(year + 1, m, d) : same;
}

export function parseEncuentraTuDescuento(html: string, store: string, today: string): HuntPromoCandidate[] {
  const [, day, month, year] = text(html.slice(-20_000)).toLowerCase().match(/datos actualizados el (\d{1,2}) de ([a-z]+) de (\d{4})/) ?? [];
  const at = month ? MONTHS.indexOf(month) + 1 : 0;
  const read = at ? iso(year!, at, day!) : undefined;
  const base = { title: "Encuentra Tu Descuento", kind: "sitio-cupones" as const, date: read && read <= today ? read : undefined };
  const out: HuntPromoCandidate[] = [];
  for (const card of html.match(/<article class="fila-dcto[\s\S]*?<\/article>/g) ?? []) {
    const [, href, label = ""] = card.match(/<a href="(detalle\.php\?ref=\w+)"[^>]*class="bcard-link"[^>]*>([\s\S]*?)<\/a>/) ?? [];
    const [head = "", hidden = ""] = label.split(/<span class="visually-hidden">/);
    const name = text(head);
    if (!href || !isStore(name, store)) continue;
    const chips = [...card.matchAll(/<span class="req[^"]*">([\s\S]*?)<\/span>/g)].map((m) => text(m[1]));
    const days = text(card.match(/class="dias-puntos"[^>]*aria-label="([^"]*)"/)?.[1]);
    const until = expiry(chips.find((c) => /^vence/i.test(c)), today);
    const noDays = "No se informan los días";
    // El nombre del banco viene en su logo; la foto del comercio no tiene texto.
    for (const bank of new Set([...card.matchAll(/<img[^>]*\balt="([^"]+)"/g)].map((m) => text(m[1]))))
      out.push(...promo({ ...base, bank, store: name, benefit: benefitText(text(hidden).replace(/^:\s*/, ""), days), conditions: [!days && noDays, ...chips.filter((c) => !/^vence/i.test(c))], until, url: `${ETD}/${href}` }));
    // "También aquí": otros bancos con descuento en la misma tienda ("Security · 50% · todos los días").
    for (const [, link, line] of card.matchAll(/<a href="(detalle\.php\?ref=\w+)">([\s\S]*?)<\/a>/g)) {
      const [bank = "", benefit = "", when = ""] = text(line).split(" · ");
      if (bank) out.push(...promo({ ...base, bank, store: name, benefit: benefitText(benefit, when), conditions: [!daysPhrase(when) && noDays], url: `${ETD}/${link}` }));
    }
  }
  return out;
}

// ─── La ficha de cada descuento: en qué aplica ───────────────────────────────

/** Dónde está el texto del beneficio en la ficha de cada sitio. */
const DETAIL: [RegExp, (html: string) => string | undefined][] = [
  [/^https:\/\/www\.bancofalabella\.cl\//, (h) => h.match(/class="DetailBanner_wrapper-content[^>]*>([\s\S]*?)<\/div>/)?.[1]],
  [/^https:\/\/itaubeneficios\.cl\//, (h) => h.match(/texto__block-1[^>]*>([\s\S]*?)<\/div>/)?.[1]],
  [/^https:\/\/personas\.bancosecurity\.cl\//, (h) => h.match(/<h1[\s\S]*?<\/h1>[\s\S]*?<div>\s*(<p>[\s\S]*?)<\/div>/)?.[1]],
  [/^https:\/\/www\.encuentratudescuento\.cl\//, (h) => h.match(/Letra chica[^<]*<\/summary>([\s\S]*?)<\/details>/)?.[1]],
];

/** Texto del beneficio en su ficha, sin formato. */
export function benefitDetail(html: string, url: string): string | undefined {
  const raw = DETAIL.find(([at]) => at.test(url))?.[1](html);
  // Encuentra Tu Descuento copia la letra chica con etiquetas escapadas ("&lt;p&gt;"): se limpia dos veces.
  const t = text(text(raw?.replace(/<\/(p|li)>/g, " · </$1>"))).replace(/https?:\/\/\S+\s*/g, "").replace(/(\s*·)+\s*/g, " · ").replace(/([.:!?]) ·/g, "$1").replace(/^ · | · $/g, "").trim();
  if (!t) return undefined;
  return t.length > 400 ? `${t.slice(0, 400).replace(/\s+\S*$/, "")}…` : t;
}

/** Primero las páginas de los bancos; al final, la que completa a los que no se pueden leer. */
export const BENEFIT_SOURCES: BenefitSource[] = [
  { label: "Página de Banco Falabella", bank: "Banco Falabella", complete: true, urls: () => ["https://www.bancofalabella.cl/descuentos"], ready: /benefitCard/, parse: parseFalabella },
  // Los destacados (Casaideas, Farmacias Ahumada) salen solo en la portada.
  { label: "Página de Itaú", bank: "Itaú", urls: () => ["https://itaubeneficios.cl/", "https://itaubeneficios.cl/beneficios/"], ready: /beneficio__item__info-location__title/, parse: parseItau },
  {
    label: "Página de Banco Security",
    bank: "Security",
    complete: true,
    urls: (s) => [`https://personas.bancosecurity.cl/beneficios?combine=${encodeURIComponent(s.trim())}&sort_bef_combine=field_vigencia_beneficio_value_DESC&sort_by=field_vigencia_beneficio_value&sort_order=DESC`],
    ready: /name="combine"/,
    parse: parseSecurity,
  },
  { label: "Encuentra Tu Descuento (otros bancos y cajas)", urls: (s) => [`${ETD}/beneficios.php?q=${encodeURIComponent(s.trim())}&todas=1`], ready: /lista-beneficios|Resultados para/, parse: parseEncuentraTuDescuento },
];

/** Se leyó en la página del propio banco (una IA también puede marcar como "banco" otro sitio: por eso se mira el enlace). */
export const isBankPage = (s: Pick<HuntSource, "url">) => /^https:\/\/(www\.bancofalabella\.cl\/descuentos|itaubeneficios\.cl|personas\.bancosecurity\.cl\/beneficios)(\/|$)/.test(s.url ?? "");

/** Lo de un banco leído en su propia página manda: se quita lo que otro sitio dice de ese mismo banco. */
export function officialFirst(items: HuntPromoCandidate[], completeBanks: string[]): HuntPromoCandidate[] {
  const read = new Set([...completeBanks.map(bankName), ...items.filter((p) => p.source.kind === "banco").map((p) => p.bank)]);
  return items.filter((p) => p.source.kind === "banco" || !read.has(p.bank));
}
