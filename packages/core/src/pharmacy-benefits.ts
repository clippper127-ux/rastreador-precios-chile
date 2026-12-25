/*
 * Descuentos de farmacias por día y medio de pago. Se anotan a mano desde las páginas oficiales, con su vencimiento:
 * los sitios que los copian mezclan promociones viejas (el "20% lunes y martes con Bci" de Salcobrand que muchos dan por
 * vigente venció en 2020 según la propia farmacia). Un descuento vencido no se cuenta: se muestra aparte, por confirmar.
 *
 * Para actualizar: abrir cada `source`, revisar días, tope y fecha, y cambiar `until` y `CHECKED_ON`.
 */

export const BENEFITS_CHECKED_ON = "2026-12-25";

export interface PharmacyBenefit {
  id: string;
  /** Nombre de la farmacia, igual que en la comparación. */
  store: string;
  /** Con qué se obtiene: "Banco de Chile", "Club Cruz Verde". */
  who: string;
  /** Para "Mis bancos y beneficios". */
  group: string;
  /** 0 = domingo … 6 = sábado. Sin días: todos. */
  days?: number[];
  percent?: number;
  /** "Hasta 40%": depende del producto. */
  upTo?: boolean;
  /** Vale para todos los medicamentos (salvo exclusiones): solo así se puede estimar un precio. */
  wholeCategory?: boolean;
  /** Tope de descuento por compra. */
  cap?: number;
  /** No vale desde este precio. */
  maxPrice?: number;
  where: "local" | "online" | "ambos";
  detail: string;
  /** Último día (aaaa-mm-dd). Sin fecha: la página oficial no la dice. */
  until?: string;
  source: string;
  /** No pude leer la página oficial del banco: lo publican sitios de descuentos. */
  unconfirmed?: boolean;
}

const YEAR_END = "2026-12-31";
const CLUB = "https://www.cruzverde.cl/club/";

export const PHARMACY_BENEFITS: PharmacyBenefit[] = [
  { id: "cv-club", store: "Cruz Verde", who: "Club Cruz Verde", group: "Clubes gratis", days: [1, 4], percent: 20, wholeCategory: true, where: "ambos", detail: "Medicamentos y vitaminas. Inscripción gratis con tu RUT; sirve cualquier medio de pago.", source: CLUB },
  { id: "cv-chile", store: "Cruz Verde", who: "Banco de Chile", group: "Banco de Chile", days: [1], percent: 25, wholeCategory: true, where: "local", detail: "Medicamentos y vitaminas; algunas categorías tienen más. Hay que estar en el Club Cruz Verde.", until: YEAR_END, source: "https://www.cruzverde.cl/descuentos-banco-chile/" },
  { id: "cv-cenco", store: "Cruz Verde", who: "Tarjeta Cencosud Scotiabank", group: "Scotiabank y Cencosud", days: [4], percent: 25, wholeCategory: true, where: "local", detail: "Medicamentos y vitaminas. Hay que estar en el Club Cruz Verde.", source: CLUB },
  { id: "cv-scotia", store: "Cruz Verde", who: "Scotiabank", group: "Scotiabank y Cencosud", days: [4], percent: 25, where: "ambos", detail: "Medicamentos y vitaminas, máximo 4 unidades por producto. Hay que estar en el Club Cruz Verde.", until: YEAR_END, source: "https://www.scotiabankchile.cl/", unconfirmed: true },
  { id: "cv-estado", store: "Cruz Verde", who: "BancoEstado con Rutpay", group: "BancoEstado", days: [3], percent: 40, cap: 25_000, where: "local", detail: "Productos seleccionados.", until: "2026-12-30", source: "https://www.bancoestado.cl/", unconfirmed: true },
  { id: "cv-spin", store: "Cruz Verde", who: "Tarjeta Spin", group: "Tarjeta Spin", percent: 7, where: "online", detail: "Se descuenta después, en tu estado de cuenta.", source: "https://www.cruzverde.cl/tarjeta-spin/" },
  { id: "cv-coopeuch", store: "Cruz Verde", who: "Socios Coopeuch", group: "Coopeuch", percent: 20, upTo: true, where: "local", detail: "Según el producto: 10% en marcas propias y 6% en medicamentos de marca.", until: YEAR_END, source: "https://www.beneficioscoopeuch.cl/detalle-beneficio/7" },

  { id: "ah-cmr", store: "Farmacias Ahumada", who: "CMR o débito Banco Falabella", group: "Banco Falabella", days: [6, 0, 1], percent: 25, wholeCategory: true, maxPrice: 90_000, where: "ambos", detail: "Medicamentos, sin tope. En la web, los primeros 6 dígitos de la tarjeta van como cupón. No vale pagando con el teléfono.", until: YEAR_END, source: "https://www.bancofalabella.cl/descuentos/detalle/farmacias-ahumada-medicamentos" },
  { id: "ah-ripley", store: "Farmacias Ahumada", who: "Mastercard Banco Ripley", group: "Banco Ripley", percent: 40, wholeCategory: true, cap: 15_000, where: "ambos", detail: "Con cupones limitados: revisa que queden antes de ir.", until: YEAR_END, source: "https://www.bancoripley.cl/beneficios-y-promociones?name=Farmacias%20Ahumada&id=beneficio10&idItem=42adff06-1f83-48a9-bb71-6f2d2144b070" },
  { id: "ah-estado", store: "Farmacias Ahumada", who: "BancoEstado", group: "BancoEstado", days: [5], percent: 40, upTo: true, where: "local", detail: "40% con Rutpay y 30% con tarjetas, en productos seleccionados y hasta agotar stock. A veces suman otro día: lo verás al buscar un remedio.", until: YEAR_END, source: "https://www.farmaciasahumada.cl/promociones/rutpay" },
  { id: "ah-itau", store: "Farmacias Ahumada", who: "Banco Itaú", group: "Itaú", percent: 25, cap: 20_000, where: "ambos", detail: "Medicamentos y vitaminas, descargando el cupón del banco.", until: YEAR_END, source: "https://www.itau.cl/", unconfirmed: true },
  { id: "ah-contigo", store: "Farmacias Ahumada", who: "Ahumada Contigo", group: "Clubes gratis", percent: 35, where: "ambos", detail: "En más de 600 remedios de uso crónico: 35% en la primera unidad y la tercera a $1. Inscripción gratis.", source: "https://www.farmaciasahumada.cl/ahumada-contigo.html" },
  { id: "ah-fonasa", store: "Farmacias Ahumada", who: "Fonasa", group: "Fonasa y cajas", days: [1, 4], where: "ambos", detail: "Precio especial en una lista de unos 2.000 productos. Busca tu remedio y verás el suyo.", source: "https://www.farmaciasahumada.cl/fonasa.html" },
  { id: "ah-cajas", store: "Farmacias Ahumada", who: "Cajas de compensación", group: "Fonasa y cajas", where: "local", detail: "Descuentos en medicamentos, con tu cédula.", source: "https://www.farmaciasahumada.cl/convenios.html" },

  { id: "sb-bci", store: "Salcobrand", who: "Bci, Lider Bci o MACHBANK", group: "Bci, Lider y MACH", percent: 20, where: "local", detail: "Solo en la primera unidad de productos de Mi Salcobrand, con el código de su app. En Bci y Lider, con tarjeta de crédito.", until: YEAR_END, source: "https://salcobrand.cl/beneficios-medios-de-pago" },
  { id: "sb-coopeuch", store: "Salcobrand", who: "Socios Coopeuch", group: "Coopeuch", percent: 25, upTo: true, where: "local", detail: "Según el producto: 6% en medicamentos de marca.", until: YEAR_END, source: "https://www.beneficioscoopeuch.cl/detalle-beneficio/6" },
  { id: "sb-andes", store: "Salcobrand", who: "Caja Los Andes", group: "Fonasa y cajas", where: "ambos", detail: "Descuentos en productos seleccionados, con tu cédula o iniciando sesión en la web.", until: YEAR_END, source: "https://salcobrand.cl/beneficios-caja-los-andes" },

  { id: "mk-ripley", store: "Meki", who: "Mastercard Banco Ripley", group: "Banco Ripley", where: "online", detail: "$5.000 menos en tu primera compra.", until: YEAR_END, source: "https://www.bancoripley.cl/beneficios-y-promociones?name=Farmacia%20Meki&id=beneficio10&idItem=cbd7ad48-8a3c-4a5c-85df-418b9fd0eaf4" },
];

export const BENEFIT_GROUPS = [...new Set(PHARMACY_BENEFITS.map((b) => b.group))].sort((a, b) => a.localeCompare(b, "es"));

const DAYS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
/** "lunes y jueves", "todos los días". */
export function benefitDays(b: PharmacyBenefit): string {
  if (!b.days) return "todos los días";
  const n = b.days.map((d) => DAYS[d]!);
  return n.length === 1 ? n[0]! : `${n.slice(0, -1).join(", ")} y ${n.at(-1)}`;
}

/** Fecha en Chile, aaaa-mm-dd. */
export const chileDate = (now = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago" }).format(now);

/** Los próximos 7 días, partiendo por hoy. */
export function nextDays(today = chileDate()): { date: string; day: number; name: string }[] {
  const start = Date.parse(`${today}T12:00:00Z`);
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(start + i * 86_400_000);
    return { date: d.toISOString().slice(0, 10), day: d.getUTCDay(), name: DAYS[d.getUTCDay()]! };
  });
}

/** Vigentes ese día, y los vencidos hace poco que conviene confirmar (dos meses; después se olvidan). */
export function benefitsOn(date: string, groups: string[] = [], list = PHARMACY_BENEFITS): { valid: PharmacyBenefit[]; expired: PharmacyBenefit[] } {
  const day = new Date(`${date}T12:00:00Z`).getUTCDay();
  const mine = list.filter((b) => (!b.days || b.days.includes(day)) && (!groups.length || groups.includes(b.group)));
  const old = new Date(Date.parse(`${date}T12:00:00Z`) - 60 * 86_400_000).toISOString().slice(0, 10);
  const byPercent = (a: PharmacyBenefit, b: PharmacyBenefit) => Number(!!a.unconfirmed) - Number(!!b.unconfirmed) || (b.percent ?? 0) - (a.percent ?? 0);
  return {
    valid: mine.filter((b) => !b.until || b.until >= date).sort(byPercent),
    expired: mine.filter((b) => b.until && b.until < date && b.until >= old).sort(byPercent),
  };
}

export interface BenefitPrice {
  benefit: PharmacyBenefit;
  price: number;
  /** El primer día que se puede usar. */
  date: string;
  today: boolean;
}

/**
 * El mejor precio estimado de la semana con un descuento que vale para todos los medicamentos. Se calcula sobre el precio
 * de lista, porque estos descuentos no se suman a las ofertas; si la oferta ya es mejor, no hay nada que mostrar.
 */
export function bestBenefitPrice(store: string, list: number, current: number, groups: string[] = [], today = chileDate()): BenefitPrice | undefined {
  let best: BenefitPrice | undefined;
  for (const d of nextDays(today))
    for (const b of benefitsOn(d.date, groups).valid) {
      if (b.store !== store || !b.percent || !b.wholeCategory || b.unconfirmed || (b.maxPrice && list >= b.maxPrice)) continue;
      const price = Math.round(list - Math.min((list * b.percent) / 100, b.cap ?? Infinity));
      if (price < current && (!best || price < best.price)) best = { benefit: b, price, date: d.date, today: d.date === today };
    }
  return best;
}
