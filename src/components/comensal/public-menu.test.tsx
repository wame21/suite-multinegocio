// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CartaMenu } from "@/lib/restaurant";

const fetchCarta = vi.fn();
vi.mock("@/lib/restaurant", () => ({ fetchCarta: (...args: unknown[]) => fetchCarta(...args) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
// jsdom no trae estos dos: los usan FilterChips (indicador deslizante) y el cambio de vista.
window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

import { PublicMenu } from "./public-menu";

const carta: CartaMenu = {
  business: { name: "La Fonda QA", logoUrl: null, accentColor: null, welcome: "Pásale" },
  design: { cover: null, palette: null },
  categories: [
    {
      id: "c1",
      name: "Tacos",
      items: [
        {
          id: "i1",
          name: "Taco al pastor",
          description: "Con piña",
          price: 25,
          photo: null,
          modifiers: [
            {
              id: "g1",
              nombre: "Salsa",
              obligatorio: false,
              min: 0,
              max: 1,
              opciones: [
                { id: "o1", nombre: "Queso extra", precio_extra: 10, disponible: true },
                { id: "o2", nombre: "Aguacate", precio_extra: 0, disponible: false },
              ],
            },
          ],
        },
      ],
    },
  ],
};

describe("PublicMenu", () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it("muestra los platillos sin carrito", async () => {
    fetchCarta.mockResolvedValue(carta);
    render(<PublicMenu token="t1" />);
    expect(await screen.findByText("Taco al pastor")).toBeTruthy();
    expect(screen.getAllByText("La Fonda QA").length).toBeGreaterThan(0);
    expect(screen.getByText("Pásale")).toBeTruthy();
    expect(fetchCarta).toHaveBeenCalledWith("t1");
    expect(screen.queryByText(/carrito/i)).toBeNull();
    expect(screen.queryByText(/Agregar/)).toBeNull();
  });

  it("el detalle muestra las opciones con su precio extra", async () => {
    fetchCarta.mockResolvedValue(carta);
    render(<PublicMenu token="t1" />);
    fireEvent.click(await screen.findByText("Taco al pastor"));
    expect(screen.getByText("Queso extra")).toBeTruthy();
    expect(screen.getByText("+$10.00")).toBeTruthy();
    expect(screen.getByText("Agotado")).toBeTruthy();
    expect(screen.queryByText(/carrito/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Volver al menú" }));
    expect(await screen.findByText("Taco al pastor")).toBeTruthy();
  });

  it("las fotos de la lista cargan solo al acercarse a la pantalla", async () => {
    const conFoto = { ...carta, categories: [{ ...carta.categories[0], items: [{ ...carta.categories[0].items[0], photo: "https://s/platillos/b1/a.jpg" }] }] };
    fetchCarta.mockResolvedValue(conFoto);
    const { container } = render(<PublicMenu token="t1" />);
    await screen.findByText("Taco al pastor");
    expect(container.querySelector("img")?.getAttribute("loading")).toBe("lazy");
  });

  it("muestra la portada y la descripción", async () => {
    fetchCarta.mockResolvedValue({ ...carta, design: { cover: "https://s/platillos/b1/portada.jpg", palette: null } });
    const { container } = render(<PublicMenu token="t1" />);
    await screen.findByText("Taco al pastor");
    const cover = container.querySelector('img[src="https://s/platillos/b1/portada.jpg"]');
    expect(cover).toBeTruthy();
    expect(cover?.getAttribute("loading")).toBeNull();
    expect(screen.getByText("Pásale")).toBeTruthy();
  });

  it("aplica la paleta del negocio", async () => {
    const palette = { background: "#101010", card: "#222222", text: "#f5f5f5", accent: "#d4a017" };
    fetchCarta.mockResolvedValue({ ...carta, design: { cover: null, palette } });
    const { unmount } = render(<PublicMenu token="t1" />);
    await screen.findByText("Taco al pastor");
    expect(document.documentElement.style.getPropertyValue("--card")).toBe("#222222");
    unmount();
    expect(document.documentElement.style.getPropertyValue("--card")).toBe("");
  });

  it("una respuesta sin design (RPC viejo) sigue mostrando el menú", async () => {
    fetchCarta.mockResolvedValue({ ...carta, design: undefined });
    render(<PublicMenu token="t1" />);
    expect(await screen.findByText("Taco al pastor")).toBeTruthy();
  });

  it("un token que no sirve muestra que no está disponible", async () => {
    fetchCarta.mockResolvedValue(null);
    render(<PublicMenu token="viejo" />);
    expect(await screen.findByText("Este menú no está disponible")).toBeTruthy();
  });
});
