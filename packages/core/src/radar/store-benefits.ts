import { foldText } from "../search";
import { chileDate } from "../pharmacy-benefits";
import { byNextDay, nextValid, sameStore, type StoreDay } from "./store-days";

/*
 * Descuentos por día en tiendas de productos (sin restaurantes, viajes ni servicios), anotados a mano desde las páginas
 * oficiales de bancos y tarjetas. Se muestran en Buscar junto con los de Telegram.
 *
 * Para actualizar: abrir cada página de SOURCES, revisar días, tope y fecha, y cambiar la lista y STORE_BENEFITS_CHECKED_ON.
 * `until` solo si la página dice la fecha. Los que no la dicen dejan de mostrarse a los FRESH_DAYS días de la revisión.
 */

export const STORE_BENEFITS_CHECKED_ON = "2026-12-25";
const FRESH_DAYS = 45;

const SOURCES = {
  // Sus condiciones piden enlazar solo a la portada. La lista está en Beneficios → Marcas y Cuotas.
  chile: "https://www.bancochile.cl",
  cmr: "https://www.bancofalabella.cl/descuentos/detalle/",
  copec: "https://copec.cdn.modyo.com/uploads/4f586fd1-0a2c-4aad-8191-5e1b4af222d4/original/PDF_dctos_Dic.pdf",
  ripley: "https://www.bancoripley.cl/beneficios-y-promociones",
  // No es oficial: Unimarc, BancoEstado y Jumbo no se pudieron leer.
  prensa: "https://www.meganoticias.cl/dato-util/539321-descuentos-supermercados-ahorro-medios-de-pago-tarjetas-23-12-2026.html",
};

type Benefit = Omit<StoreDay, "seen" | "official" | "weeks">;

/** Tiendas de un solo rubro con descuento en todo lo que venden. */
const ONE_KIND = ["Superzoo", "Dr. Pet", "Beauty Plus", "Contrapunto", "Imanix"];

const YEAR_END = "2026-12-31";
const [DOM, LUN, MAR, MIE, JUE, VIE, SAB] = [0, 1, 2, 3, 4, 5, 6];
const CMR = "CMR o débito Banco Falabella";
const CUPON = "Con el código que entrega el banco.";
/** Va junto con `sixDigits`. */
const SEIS = "En la web, ingresa los dígitos como cupón y paga con esa tarjeta.";

const chile = (store: string, percent: number, days: number[], more: Partial<Benefit> = {}): Benefit => ({ store, percent, days, who: "Banco de Chile", url: SOURCES.chile, ...more });
const cmr = (page: string, b: Omit<Benefit, "who" | "url"> & { who?: string }): Benefit => ({ who: CMR, ...b, url: SOURCES.cmr + page });
const copec = (store: string, percent: number, days: number[], more: Partial<Benefit> = {}): Benefit => ({ store, percent, days, who: "Copec Pay", until: YEAR_END, url: SOURCES.copec, ...more });
const ripley = (store: string, percent: number, days: number[], more: Partial<Benefit> = {}): Benefit => ({ store, percent, days, who: "Mastercard Banco Ripley", url: SOURCES.ripley, ...more });

/** Comida preparada, para mascotas o con sabor a carne no cuenta como carne. */
const NOT_MEAT = "^(?!.*\\b(?:perros?|gatos?|mascotas?|sabor|sopa|caldo|salsa|snack|hamburguesas?|molida|nuggets?|juguete)\\b)";

export const STORE_BENEFITS: Benefit[] = [
  // Supermercados
  cmr("dias-d-6-dcto-total-de-tu-boleta", { store: "Tottus", percent: 6, days: [LUN], where: "online", detail: "En el total de la boleta. Excluye electrohogar." }), // La página dice hasta octubre de 2027.
  cmr("dias-d-20-pollo-y-pavo", { store: "Tottus", percent: 20, days: [MAR], on: "pollo y pavo", match: `${NOT_MEAT}.*\\b(?:pollo|pavo)\\b`, where: "online", until: YEAR_END }),
  cmr("carnes-vinos-cervezas", { store: "Tottus", percent: 20, days: [MIE], on: "carnes", match: `${NOT_MEAT}.*\\b(?:carnes?|vacuno|lomo|posta|asado|entrana)\\b`, where: "online", detail: "Excluye carnes preparadas o molidas.", until: YEAR_END }),
  cmr("carnes-vinos-cervezas", { store: "Tottus", percent: 40, days: [MIE], on: "cervezas Royal Guard", match: "\\broyal guard\\b", where: "online", until: YEAR_END }),
  copec("Mercado Libre", 20, [MAR], { on: "Supermercado", upTo: true, where: "online", detail: "20% la primera vez y 10% después. Compra mínima $29.990, tope $10.000." }),
  { store: "Jumbo", percent: 5, days: [MIE], who: "Tarjeta Cencosud Scotiabank", code: "TCENCO", detail: "El código es para compras por internet.", url: SOURCES.prensa, unconfirmed: true },
  { store: "Santa Isabel", percent: 5, days: [MIE], who: "Tarjeta Cencosud Scotiabank", code: "TCENCO", detail: "El código es para compras por internet.", url: SOURCES.prensa, unconfirmed: true },
  { store: "Unimarc", percent: 30, upTo: true, days: [MAR, MIE, JUE], who: "BancoEstado", detail: "Tope $10.000.", until: YEAR_END, url: SOURCES.prensa, unconfirmed: true },
  { store: "Unimarc", percent: 6, days: [LUN], who: "Tarjetas Banco Ripley", until: YEAR_END, url: SOURCES.prensa, unconfirmed: true },

  // Grandes tiendas y hogar
  cmr("panales-falabella", { store: "Falabella", percent: 20, days: [MAR], on: "Pañales", who: "CMR", code: "PAÑALES20", where: "online", detail: "La página dice hasta fin de año, pero su letra chica habla de octubre.", until: YEAR_END, unconfirmed: true }),
  cmr("20-klimber-sodimac", { store: "Sodimac", percent: 20, days: [LUN], on: "la marca Klimber", match: "\\bklimber\\b", who: "CMR", where: "online", until: YEAR_END }),
  chile("Fabrics", 40, [MAR, SAB], { upTo: true, on: "ropa de cama y baño", match: "\\b(?:sabanas?|plumon(?:es)?|cubrecamas?|toallas?|ropa de cama|fundas? de almohada)\\b" }),

  // Mascotas
  cmr("superzoo", { store: "Superzoo", percent: 20, days: [VIE], on: "Mascotas", where: "online", detail: `Compra mínima $25.000, hasta 500 cupones por día. ${SEIS}`, sixDigits: true, until: YEAR_END }),
  copec("Superzoo", 20, [SAB], { on: "Mascotas", where: "online", detail: "Compra mínima $50.000." }),
  ripley("Superzoo", 20, [SAB], { on: "Mascotas", where: "online", detail: "Solo en tu primera compra." }),
  cmr("dr-pet", { store: "Dr. Pet", percent: 20, days: [JUE], on: "Mascotas", where: "ambos", detail: `Excluye Brit Care y farmacia. ${SEIS}`, sixDigits: true, until: YEAR_END }),
  chile("Dr. Pet", 25, [MAR], { on: "Mascotas", where: "local" }),

  // Belleza, salud y libros
  cmr("beauty-plus", { store: "Beauty Plus", percent: 40, days: [MIE], on: "Belleza", where: "ambos", detail: `Compra mínima $9.990. ${SEIS}`, sixDigits: true, until: YEAR_END }),
  copec("Pichara", 20, [JUE], { on: "Belleza", where: "online", detail: "Excluye muebles y electrónicos." }),
  ripley("All Nutrition", 20, [JUE], { on: "Suplementos", detail: "En la categoría de salud." }),
  copec("Contrapunto", 20, [LUN, MAR, MIE, JUE, VIE], { on: "libros", match: "\\blibros?\\b", where: "ambos" }),
  copec("Imanix", 20, [], { on: "Juguetes", where: "online", detail: "No se suma a otras promociones." }),

  // Ropa y zapatillas
  copec("Flores", 25, [], { on: "lencería", match: "\\b(?:lenceria|sosten(?:es)?|calzon(?:es)?|pijamas?|ropa interior)\\b", where: "ambos", detail: SEIS, sixDigits: true }),
  copec("Everlast", 10, [], { where: "online", detail: `En la categoría Novedades. ${SEIS}`, sixDigits: true }),
  chile("Adidas", 30, [MIE, JUE, VIE], { where: "online", detail: `En adidas.cl/alianza. ${CUPON}`, until: YEAR_END }),
  chile("Puma", 30, [LUN, MAR, MIE], { upTo: true, where: "online", until: YEAR_END }),
  chile("Zapatos.cl", 20, [MIE, JUE, VIE], { where: "online", detail: `Tope $50.000. Excluye Vans. ${CUPON}`, until: YEAR_END }),
  chile("Under Armour", 20, [MIE, JUE, VIE], { where: "ambos", detail: "Tope $50.000. En la web, con el código que entrega el banco.", until: YEAR_END }),
  chile("Rockford", 20, [MIE, JUE, VIE], { where: "ambos", detail: "En la web, tope $50.000 y con el código que entrega el banco.", until: YEAR_END }),
  chile("Crocs", 20, [MIE, JUE, VIE], { where: "ambos", detail: "En la web, tope $50.000 y con el código que entrega el banco. Excluye colaboraciones.", until: YEAR_END }),
  chile("Columbia", 20, [MIE, JUE, VIE], { where: "ambos" }),
  chile("Merrell", 20, [MIE, JUE, VIE], { where: "ambos" }),
  chile("Hush Puppies", 20, [MIE, JUE, VIE], { where: "ambos" }),
  chile("Burton", 20, [MIE, JUE, VIE], { where: "ambos" }),
  chile("7veinte", 20, [MIE, JUE, VIE], { where: "ambos" }),
  chile("JanSport", 20, [MIE, JUE, VIE], { where: "online" }),
  chile("Keds", 20, [MIE, JUE, VIE], { where: "online" }),
  chile("Azaleia", 20, [MIE, JUE, VIE], { where: "ambos" }),
  chile("Marathon", 20, [MIE], { on: "zapatillas", match: "\\bzapatillas?\\b", where: "ambos" }),
  chile("Bata", 25, [JUE, VIE], { where: "ambos" }),
  chile("North Star", 25, [JUE, VIE], { where: "ambos" }),
  chile("Bubblegummers", 25, [JUE, VIE], { where: "ambos" }),
  chile("Weinbrenner", 25, [JUE, VIE], { where: "ambos" }),
  chile("Lippi", 30, [MIE], { where: "local" }),
  chile("Lee", 20, [LUN], { where: "ambos" }),
  chile("Wrangler", 20, [LUN], { where: "ambos" }),
  chile("Guess", 20, [LUN], { where: "ambos" }),
  chile("Everlast", 30, [LUN], { where: "local" }),
  chile("Benetton", 20, [LUN, MAR, MIE, JUE], { where: "local" }),
  chile("Lounge", 20, [DOM], { where: "ambos" }),
  chile("Xtrem", 20, [DOM], { where: "ambos" }),
  chile("Victoria's Secret", 20, [MIE], { where: "local" }),
  chile("Leonisa", 20, [MAR], { where: "local" }),
  chile("Fashion's Park", 25, [], { upTo: true, where: "ambos" }),
  chile("Totto", 30, [], { where: "ambos" }),
  ripley("Revesderecho", 40, [JUE], { detail: "Tope $20.000." }),
  chile("Revesderecho", 20, [MIE, SAB], { detail: "Miércoles en tienda y web; sábado solo en la web." }),
];

/** Los que siguen vigentes hoy o valen en los próximos 7 días. */
export function officialStoreDays(today = chileDate()): StoreDay[] {
  const seen = `${STORE_BENEFITS_CHECKED_ON}T15:00:00.000Z`;
  const fresh = (Date.parse(today) - Date.parse(STORE_BENEFITS_CHECKED_ON)) / 86_400_000 <= FRESH_DAYS;
  return STORE_BENEFITS.filter((b) => (b.until || fresh) && nextValid(b, today)).map((b) => ({ ...b, ...(ONE_KIND.includes(b.store) && { wholeStore: true }), seen, official: true }));
}

/** Suma los oficiales a los de Telegram. Si los dos cuentan el mismo descuento queda el oficial, que trae las condiciones. */
export function mergeStoreDays(official: StoreDay[], posted: StoreDay[], today = chileDate()): StoreDay[] {
  const same = (a: StoreDay, b: StoreDay) =>
    sameStore(a.store, b.store) &&
    a.on === b.on &&
    foldText(a.who ?? "") === foldText(b.who ?? "") &&
    (!a.days.length || !b.days.length || a.days.some((d) => b.days.includes(d)));
  return [...official, ...posted.filter((p) => !official.some((o) => !o.unconfirmed && same(o, p)))].sort(byNextDay(today));
}
