"use client";

import { Check, Copy, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { copyText } from "@/lib/copy";

/** Copia un código de cupón al portapapeles y confirma (también para lectores de pantalla). `compact`: solo el ícono. */
export function CopyCodeButton({ code, compact = false }: { code: string; compact?: boolean }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const copied = state === "copied";
  const failed = state === "failed";
  return (
    <Button
      type="button"
      size={compact ? "icon" : "sm"}
      variant={compact ? "ghost" : "outline"}
      onClick={async () => {
        setState((await copyText(code)) ? "copied" : "failed");
        setTimeout(() => setState("idle"), 2500);
      }}
      aria-label={copied ? `Código ${code} copiado` : failed ? `No se pudo copiar: selecciona el código ${code}` : `Copiar código ${code}`}
      title={failed ? "Tu navegador no deja copiar: selecciona el código" : undefined}
    >
      {copied ? <Check aria-hidden /> : failed ? <X aria-hidden /> : <Copy aria-hidden />}
      {!compact && (copied ? "Copiado" : failed ? "No se pudo" : "Copiar")}
    </Button>
  );
}
