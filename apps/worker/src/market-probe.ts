import { env } from "./env";

/* Diagnóstico: robots.txt completo de un sitio, para leer sus reglas a ojo (`pnpm --filter @rastreador/worker market:probe`). */
for (const host of ["www.lider.cl", "super.lider.cl", "www.acuenta.cl", "www.farmaciasahumada.cl"]) {
  const r = await fetch(`https://${host}/robots.txt`, { headers: { "user-agent": env.userAgent }, signal: AbortSignal.timeout(12_000) });
  const lines = (await r.text()).split("\n").map((l) => l.trim());
  console.log(`# ${host}: ${r.status}, ${lines.length} líneas`);
  for (const l of lines.filter((l) => /^(user-agent|allow|disallow|crawl)/i.test(l)).slice(0, 70)) console.log(`#    ${l.slice(0, 120)}`);
}
