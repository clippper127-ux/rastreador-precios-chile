/** Un error técnico, dicho en simple: qué pasó, qué hacer y si le toca a la persona o se arregla solo. */
export interface ErrorHelp {
  what: string;
  todo: string;
  /** `true`: necesita que la persona haga algo. */
  yours: boolean;
}

/** Dónde ocurrió: el mismo "HTTP 403" se arregla distinto en una tienda, en un producto seguido o en una clave. */
export type ErrorPlace = "store" | "product" | "key" | "channel";

const help = (what: string, todo: string, yours = false): ErrorHelp => ({ what, todo, yours });

const RULES: [RegExp, (place: ErrorPlace, raw: string) => ErrorHelp][] = [
  [/not_found|ya no muestra|HTTP (404|410)\b/i, (p, raw) =>
    p === "product"
      ? help("La tienda ya no muestra este producto.", "Abre el link para confirmarlo. Si no está, elimina el seguimiento o agrega el producto en otra tienda.", true)
      : /ya no muestra/i.test(raw)
        ? help("Falta un producto que alguien sigue; la tienda funciona.", "Revisa ese producto en Seguidos.")
        : help("La página ya no existe.", "Si te abre en el navegador, copia el detalle técnico y pide el arreglo.")],
  [/saldo|HTTP 402\b|quota|credit/i, () => help("Se acabó el saldo gratis de este mes.", "Vuelve solo cuando el plan gratis se renueva. No hace falta pagar.")],
  [/robots/i, () => help("La tienda no permite que un programa lea esa página.", "La app respeta esa regla. Revisa el precio directo en la tienda.")],
  [/HTTP 401\b|invalid.*key|unauthorized|clave (no|inv)/i, (p) =>
    p === "key"
      ? help("La clave ya no es válida.", "Crea una nueva en la página del servicio y reemplázala en Ajustes.", true)
      : help("La página pide iniciar sesión.", "La app no puede leerla. Revisa el precio directo en la tienda.")],
  [/HTTP 429\b|too many|límite/i, () => help("Se hicieron muchas consultas seguidas.", "Espera unos minutos: se vuelve a intentar solo.")],
  [/HTTP 403\b|blocked|anti-bot|desafío/i, (p) =>
    p === "key"
      ? help("El servicio rechazó la clave.", "Revisa en su página que la clave siga activa.", true)
      : help("La tienda no dejó entrar a la app.", "La app no se salta esos bloqueos: vuelve a probar sola más tarde. Mientras, revisa el precio directo en la tienda.")],
  [/HTTP 400\b/i, (p) =>
    p === "key"
      ? help("El servicio no pudo hacer la última consulta. Tu clave está bien guardada.", "Vuelve a buscar en un rato. Si se repite todo un día, hay que corregir la app: copia el detalle técnico y pide el arreglo.")
      : help("La tienda no entendió la consulta.", "Si se repite, hay que corregir la app: copia el detalle técnico y pide el arreglo.")],
  [/HTTP 5\d\d\b/i, () => help("El sitio tiene una falla propia.", "Se vuelve a intentar solo. No tienes que hacer nada.")],
  [/time-?d?.?out|timeout|aborted/i, () => help("Tardó demasiado en responder.", "Se vuelve a intentar solo. No tienes que hacer nada.")],
  [/certificado|TLS|fetch failed|ECONN|ENOTFOUND|network/i, () => help("No se pudo conectar con el sitio.", "Se vuelve a intentar solo. Si la página tampoco abre en tu navegador, el problema es del sitio.")],
  [/JSON-LD|sin precio|parse|no trae/i, () => help("La página abrió, pero no se pudo leer el precio.", "Seguramente la tienda cambió su página. Hay que corregir la app: copia el detalle técnico y pide el arreglo.")],
];

export function explainError(raw: string | null | undefined, place: ErrorPlace): ErrorHelp {
  const rule = RULES.find(([re]) => re.test(raw ?? ""));
  return rule ? rule[1](place, raw ?? "") : help("Algo falló y no hay más detalle.", "Se vuelve a intentar solo. Si sigue mañana, copia el detalle técnico y pide el arreglo.");
}
