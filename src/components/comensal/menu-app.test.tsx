// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const fetchTableMenu = vi.fn();
vi.mock("@/lib/restaurant", () => ({ fetchTableMenu: (...a: unknown[]) => fetchTableMenu(...a), placeTableOrder: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("./call-waiter", () => ({ CallWaiter: () => null }));
// jsdom no trae estos dos: los usan FilterChips y el cambio de vista.
window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

import { MenuApp } from "./menu-app";

const menu = {
  business: { name: "La Fonda QA", logoUrl: null, accentColor: null, welcome: "Pásale" },
  table: { name: "Mesa 1", area: "Salón" },
  cardAtTable: false,
  methods: ["efectivo"],
  design: { cover: "https://s/platillos/b1/portada.jpg", palette: null },
  categories: [],
};

describe("MenuApp", () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); localStorage.clear(); });

  it("la bienvenida muestra la portada del negocio", async () => {
    fetchTableMenu.mockResolvedValue(menu);
    const { container } = render(<MenuApp token="t1" />);
    await screen.findByText("¿Cómo te llamas?");
    expect(container.querySelector('img[src="https://s/platillos/b1/portada.jpg"]')).toBeTruthy();
  });
});
