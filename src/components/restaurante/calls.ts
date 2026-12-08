import type { CallReason, TableCall } from "@/lib/restaurant";

/** Lo que ve el comensal al elegir el motivo y lo que lee el mesero. */
export const CALL_REASONS: Record<CallReason, string> = {
  pedir: "Quiero pedir algo más",
  duda: "Tengo una duda",
  pago: "Ayuda con el pago",
};

export const callTitle = (c: Pick<TableCall, "reason">) => (c.reason ? CALL_REASONS[c.reason] : "Llamada general");

/** Llamadas abiertas, la más antigua primero: una atendida sale; una nueva entra al final. */
export function upsertCall(list: TableCall[], c: TableCall): TableCall[] {
  if (c.attendedAt) return list.filter((x) => x.id !== c.id);
  return list.some((x) => x.id === c.id) ? list.map((x) => (x.id === c.id ? c : x)) : [...list, c];
}

/** Lectura inicial + lo que llegó en vivo mientras cargaba (más nuevo que la lectura). */
export const mergeCalls = (fetched: TableCall[], live: TableCall[]) => live.reduce(upsertCall, fetched);
