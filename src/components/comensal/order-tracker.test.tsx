// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const fetchOrderStatus = vi.fn();
vi.mock("@/lib/restaurant", () => ({ fetchOrderStatus: (...a: unknown[]) => fetchOrderStatus(...a), notifyTransfer: vi.fn() }));
vi.mock("./call-waiter", () => ({ CallWaiter: () => null }));

import { OrderTracker } from "./order-tracker";

const order = {
  folio: "A-7", status: "en_preparacion", customerName: "Ana", items: [], note: null, total: 50, paymentMethod: "efectivo", cardAtTable: false,
  transferNotified: false, table: "Mesa 1", business: "La Fonda QA", logoUrl: "https://s/logos/b1/logo.png", design: { cover: null, palette: null },
  transfer: null, createdAt: "2026-12-09T12:00:00Z", paidAt: null, preparingAt: null, readyAt: null, deliveredAt: null, cancelledAt: null,
};

describe("OrderTracker", () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it("muestra el logo y aplica la paleta del negocio mientras está montado", async () => {
    const palette = { background: "#101010", card: "#222222", text: "#f5f5f5", accent: "#d4a017" };
    fetchOrderStatus.mockResolvedValue({ ...order, design: { cover: null, palette } });
    const { container, unmount } = render(<OrderTracker token="t1" tracking="k1" />);
    await screen.findByText("Pedido A-7");
    expect(container.querySelector('img[src="https://s/logos/b1/logo.png"]')).toBeTruthy();
    expect(document.documentElement.style.getPropertyValue("--card")).toBe("#222222");
    unmount();
    expect(document.documentElement.style.getPropertyValue("--card")).toBe("");
  });
});
