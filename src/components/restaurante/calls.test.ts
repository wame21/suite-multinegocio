import { describe, expect, it } from "vitest";
import type { TableCall } from "@/lib/restaurant";
import { callTitle, mergeCalls, upsertCall } from "./calls";

const call = (id: string, patch: Partial<TableCall> = {}): TableCall => ({
  id, tableId: "t1", reason: null, note: null, createdAt: `2026-12-08T10:0${id}:00Z`, attendedAt: null, ...patch,
});

describe("llamadas al mesero", () => {
  it("una llamada nueva entra a la lista de abiertas", () => {
    expect(upsertCall([call("1")], call("2")).map((c) => c.id)).toEqual(["1", "2"]);
  });

  it("una llamada atendida sale de la lista", () => {
    expect(upsertCall([call("1"), call("2")], call("1", { attendedAt: "2026-12-08T10:05:00Z" })).map((c) => c.id)).toEqual(["2"]);
  });

  it("un cambio a una llamada abierta la reemplaza sin duplicarla", () => {
    const list = upsertCall([call("1")], call("1", { note: "sin hielo" }));
    expect(list).toHaveLength(1);
    expect(list[0].note).toBe("sin hielo");
  });

  it("lo que llegó en vivo mientras cargaba se suma a la lectura sin duplicar", () => {
    const merged = mergeCalls([call("1"), call("2")], [call("2", { reason: "duda" }), call("3")]);
    expect(merged.map((c) => `${c.id}:${c.reason ?? "-"}`)).toEqual(["1:-", "2:duda", "3:-"]);
  });

  it("sin motivo, la llamada es general", () => {
    expect(callTitle(call("1"))).toBe("Llamada general");
    expect(callTitle(call("1", { reason: "pago" }))).toBe("Ayuda con el pago");
  });
});
