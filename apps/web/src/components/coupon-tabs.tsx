import { CreditCard, Sparkles, Ticket } from "lucide-react";
import { SectionTabs } from "./section-tabs";

const TABS = [
  { id: "radar", href: "/cupones", label: "Códigos", icon: Ticket },
  { id: "tarjetas", href: "/cupones/tarjetas", label: "Tarjetas y BIN", icon: CreditCard },
  { id: "buscar", href: "/cupones/buscar", label: "Buscador", icon: Sparkles },
] as const;

/** Pestañas de Cupones: los del Radar y el buscador profundo. */
export function CouponTabs({ current }: { current: (typeof TABS)[number]["id"] }) {
  return <SectionTabs label="Secciones de cupones" tabs={TABS} current={current} className="-mt-4 mb-2" />;
}
