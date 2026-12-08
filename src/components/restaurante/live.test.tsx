// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TableCall, TableOrder } from "@/lib/restaurant";
import { useErp } from "@/lib/store";
import { useRestaurantLive, useTableCalls } from "./live";

// Lo que "hay en la base" en cada lectura, y los callbacks que el hook le da al canal.
const db = vi.hoisted(() => ({
  orders: [] as unknown[],
  calls: [] as unknown[],
  onOrder: undefined as ((o: unknown) => void) | undefined,
  onCall: undefined as ((c: unknown) => void) | undefined,
  joinedOrders: undefined as (() => void) | undefined,
  joinedCalls: undefined as (() => void) | undefined,
  // Negocio con el que se suscribió cada canal.
  ordersBusiness: undefined as string | undefined,
  callsBusiness: undefined as string | undefined,
}));

vi.mock("@/lib/restaurant", () => ({
  listTableOrders: async () => db.orders,
  listTables: async () => [],
  listOpenCalls: async () => db.calls,
  subscribeTableOrders: (businessId: string, on: (o: unknown) => void, joined?: () => void) => {
    db.ordersBusiness = businessId;
    db.onOrder = on;
    db.joinedOrders = joined;
    return () => {};
  },
  subscribeTableCalls: (businessId: string, on: (c: unknown) => void, joined?: () => void) => {
    db.callsBusiness = businessId;
    db.onCall = on;
    db.joinedCalls = joined;
    return () => {};
  },
  setTableOrderStatus: vi.fn(),
  attendTableCall: vi.fn(),
}));

const order = (id: string, patch: Partial<TableOrder> = {}) =>
  ({ id, status: "por_pagar", createdAt: `2026-12-08T10:0${id}:00Z`, ...patch }) as TableOrder;
const call = (id: string, patch: Partial<TableCall> = {}): TableCall => ({
  id, tableId: "t1", reason: null, note: null, createdAt: `2026-12-08T10:0${id}:00Z`, attendedAt: null, ...patch,
});

// Los hooks solo se suscriben con el negocio activo conocido.
const setBusiness = (businessId: string) => useErp.setState({ profile: { businessId } as never });
beforeEach(() => setBusiness("b1"));
afterEach(cleanup);

it("se suscribe solo a los cambios del negocio activo", async () => {
  setBusiness("b7");
  renderHook(() => (useRestaurantLive(), useTableCalls()));
  await waitFor(() => expect([db.ordersBusiness, db.callsBusiness]).toEqual(["b7", "b7"]));
});

describe("reconexión de Realtime", () => {
  it("al volver a unirse, los pedidos muestran lo que cambió durante el hueco", async () => {
    db.orders = [order("1")];
    const { result } = renderHook(() => useRestaurantLive());
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.orders.map((o) => o.status)).toEqual(["por_pagar"]);

    // Sin conexión: el pedido se pagó y entró otro; ningún evento llegó.
    db.orders = [order("2"), order("1", { status: "pagado" })];
    await act(async () => db.joinedOrders?.());

    expect(result.current.orders.map((o) => `${o.id}:${o.status}`)).toEqual(["2:por_pagar", "1:pagado"]);
  });

  it("al volver a unirse, una llamada atendida durante el hueco ya no aparece", async () => {
    db.calls = [call("1"), call("2")];
    const { result } = renderHook(() => useTableCalls());
    await waitFor(() => expect(result.current.loaded).toBe(true));

    db.calls = [call("2")];
    await act(async () => db.joinedCalls?.());

    expect(result.current.calls.map((c) => c.id)).toEqual(["2"]);
  });

  it("un evento que llega mientras se vuelve a leer no se pierde", async () => {
    db.calls = [];
    const { result } = renderHook(() => useTableCalls());
    await waitFor(() => expect(result.current.loaded).toBe(true));

    db.calls = [call("1")];
    await act(async () => {
      db.joinedCalls?.();
      db.onCall?.(call("2"));
    });

    expect(result.current.calls.map((c) => c.id)).toEqual(["1", "2"]);
  });
});
