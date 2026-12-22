import { createDb, schema } from "@rastreador/db";
import { checkDealStock } from "@rastreador/db/stock-check";
import { and, desc, gt, sql } from "drizzle-orm";
import { env } from "./env";

/*
 * Diagnóstico de la revisión de stock (`pnpm --filter @rastreador/worker stock:probe`): la corre sobre ofertas recientes,
 * una por tienda y hasta 3 en las más comunes. No avisa a nadie. Imprime solo tienda, resultado y tiempo.
 */
const db = createDb(env.databaseUrl, { max: 2 });
try {
  const posts = await db
    .select()
    .from(schema.dealPosts)
    .where(and(gt(schema.dealPosts.postedAt, new Date(Date.now() - 2 * 86_400_000)), sql`(jsonb_array_length(${schema.dealPosts.storeLinks}) > 0 or cardinality(${schema.dealPosts.links}) > 0)`))
    .orderBy(desc(schema.dealPosts.postedAt))
    .limit(300);
  const seen = new Map<string, number>();
  const until = Date.now() + 90_000;
  const total = { in: 0, out: 0, unknown: 0 };
  for (const p of posts) {
    if (Date.now() > until) break;
    const url = (p.storeLinks as { url: string }[])[0]?.url ?? p.links[0];
    const key = url && URL.canParse(url) ? new URL(url).hostname : "";
    if ((seen.get(key) ?? 0) >= 3) continue;
    seen.set(key, (seen.get(key) ?? 0) + 1);
    const t = Date.now();
    const r = await checkDealStock(db, p).catch((e: Error) => ({ state: "unknown" as const, host: `${key} (${e.message.slice(0, 60)})`, via: undefined, price: undefined }));
    total[r.state]++;
    console.log(`${r.state.padEnd(8)} ${r.host ?? "(sin link de compra)"} ${r.via ?? ""} ${r.price ?? ""} ${Date.now() - t} ms`);
  }
  console.log(`Total: ${JSON.stringify(total)} de ${posts.length} ofertas recientes`);
} finally {
  await db.$client.end();
}
