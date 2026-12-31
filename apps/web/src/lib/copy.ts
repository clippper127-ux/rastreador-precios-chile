/**
 * Copia un texto. Algunos navegadores (ventanas dentro de otra app, permisos bloqueados) rechazan el portapapeles
 * moderno: ahí se usa el método antiguo, que no pide permiso. Devuelve si de verdad se copió.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const before = document.activeElement;
    const box = document.createElement("textarea");
    box.value = text;
    box.readOnly = true;
    box.style.cssText = "position:fixed;top:0;left:0;opacity:0;font-size:16px";
    document.body.append(box);
    box.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      /* tampoco se puede: lo dice quien llama */
    }
    box.remove();
    if (before instanceof HTMLElement) before.focus({ preventScroll: true });
    return ok;
  }
}
