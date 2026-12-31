"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Producto recién agregado: el historial llega unos segundos después. Se actualiza sola, tres veces. */
export function RefreshWhileNew() {
  const router = useRouter();
  useEffect(() => {
    const timers = [4_000, 10_000, 20_000].map((ms) => setTimeout(() => router.refresh(), ms));
    return () => timers.forEach(clearTimeout);
  }, [router]);
  return null;
}
