import { CreditCard } from "lucide-react";

/** El descuento se activa en la web con los 6 primeros dígitos de la tarjeta (solo si la página oficial lo dice). */
export function SixDigitsTag() {
  return (
    <span className="my-1 flex w-fit items-center gap-1 rounded-xl bg-accent px-2 py-0.5 text-xs font-medium text-accent-foreground">
      <CreditCard aria-hidden className="size-3.5 shrink-0" />
      Con los 6 primeros dígitos
    </span>
  );
}
