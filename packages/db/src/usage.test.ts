import net from "node:net";
import { expect, it } from "vitest";
import { buildReport, countDbTraffic, pendingTraffic, usageWarnings } from "./usage";

it("ritmo mensual sin contar el primer día ni hoy (incompletos)", () => {
  const rows = [
    { day: "2026-12-20", source: "radar", bytes: 9e9 },
    { day: "2026-12-21", source: "radar", bytes: 100e6 },
    { day: "2026-12-22", source: "web", bytes: 200e6 },
    { day: "2026-12-23", source: "web", bytes: 1 },
  ];
  const r = buildReport(50e6, rows, "2026-12-23");
  expect(r.monthly).toBe(150e6 * 30);
  expect(r.bySource[0]!.source).toBe("radar");
  expect(buildReport(0, rows.slice(0, 1), "2026-12-20").monthly).toBeUndefined();
});

it("avisa con margen y solo lo que corresponde", () => {
  const base = { dbBytes: 60e6, last30: 1e9, days: 5, bySource: [] };
  expect(usageWarnings(base, 200)).toEqual([]);
  expect(usageWarnings({ ...base, monthly: 4.5e9 }).map((w) => w.id)).toEqual(["ritmo"]);
  expect(usageWarnings({ ...base, last30: 4.2e9, monthly: 9e9, dbBytes: 420e6 }, 10).map((w) => w.id)).toEqual(["salida", "base", "google"]);
});

it("cuenta solo lo que llega por el puerto de la base", async () => {
  const listen = async () => {
    const s = net.createServer((x) => x.end("x".repeat(5000)));
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    return { s, port: (s.address() as net.AddressInfo).port };
  };
  const [db, shop] = [await listen(), await listen()];
  countDbTraffic(db.port);
  const before = pendingTraffic();
  const read = (port: number) => new Promise<void>((r) => new net.Socket().connect(port, "127.0.0.1").resume().once("close", () => r()));
  await read(shop.port);
  expect(pendingTraffic() - before).toBe(0);
  await read(db.port);
  expect(pendingTraffic() - before).toBe(5000);
  await Promise.all([db.s, shop.s].map((s) => new Promise((r) => s.close(r))));
});
