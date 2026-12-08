import type { MovementType } from "@/lib/types";

export const MOVE_LABEL: Record<MovementType, { label: string; cls: string }> = {
  venta: { label: "Venta", cls: "bg-ch-web/12 text-ch-web" },
  entrada: { label: "Entrada", cls: "bg-success/12 text-success" },
  traspaso: { label: "Traspaso", cls: "bg-ch-mayoreo/12 text-ch-mayoreo" },
  ajuste: { label: "Ajuste", cls: "bg-warning/15 text-warning" },
  cancelacion: { label: "Devolución", cls: "bg-muted text-muted-foreground" },
};
