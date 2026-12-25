import { compareMedicines, perUnitLabel } from "@rastreador/core";
import { createDb } from "@rastreador/db";
import { searchPharmacies } from "@rastreador/db/store-search";
import { env } from "./env";

/*
 * Diagnóstico del comparador de remedios (`pnpm --filter @rastreador/worker pharmacy:probe`), con remedios comunes de
 * ejemplo (nunca lo que busca una persona: los registros son públicos). Solo farmacias que lo permiten en robots.txt.
 */
const db = createDb(env.databaseUrl, { max: 3 });
try {
  for (const q of ["losartan 50 mg", "paracetamol 500 mg", "eutirox 100 mcg", "omeprazol 20 mg", "metformina 850 mg", "amoxicilina clavulanico 875 mg", "salbutamol inhalador", "ibuprofeno"]) {
    const t = Date.now();
    const found = await searchPharmacies(db, q);
    const c = compareMedicines(q, found);
    console.log(`# ${q} (${Date.now() - t} ms): ${found.map((f) => `${f.store}=${f.ok ? f.offers.length : "FALLÓ"}`).join(" ")} · activo ${c.active} · ${c.groups.length} grupos, ${c.loose.length} sin comparar`);
    for (const g of c.groups.slice(0, 4)) {
      console.log(`#   [${g.label}] ${g.stores} farmacias, ${g.rows.length} productos`);
      for (const r of [...g.rows.slice(0, 4), ...g.rows.slice(4).slice(-1)]) console.log(`#       ${r.store}: ${perUnitLabel(r)} · $${r.price} x${r.med.amount} · ${r.offer.title.slice(0, 80)}${r.offer.active ? ` {${r.offer.active.slice(0, 30)}}` : ""}`);
    }
    for (const r of c.loose.slice(0, 4)) console.log(`#   aparte: ${r.store} ${r.offer.title.slice(0, 80)}`);
    await new Promise((r) => setTimeout(r, 1500));
  }
} finally {
  await db.$client.end();
}
