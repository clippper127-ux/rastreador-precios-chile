import { Pill, ShoppingBag } from "lucide-react";
import { SectionTabs } from "./section-tabs";

const TABS = [
  { id: "productos", href: "/", label: "Productos", icon: ShoppingBag },
  { id: "remedios", href: "/remedios", label: "Remedios", icon: Pill },
] as const;

/** Pestañas de Buscar: productos en tiendas y remedios en farmacias. */
export function SearchTabs({ current }: { current: (typeof TABS)[number]["id"] }) {
  return <SectionTabs label="Qué buscar" tabs={TABS} current={current} className="sm:mx-auto" />;
}
