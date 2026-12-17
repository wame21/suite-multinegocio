// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getRestaurantSettings = vi.fn();
const listMenu = vi.fn();
const setMenuOrder = vi.fn();
vi.mock("@/lib/restaurant", () => ({
  getRestaurantSettings: (...a: unknown[]) => getRestaurantSettings(...a),
  listMenu: (...a: unknown[]) => listMenu(...a),
  setMenuOrder: (...a: unknown[]) => setMenuOrder(...a),
}));
const patchRestaurant = vi.fn();
const patchProfile = vi.fn();
const readProfile = vi.fn();
vi.mock("@/app/configuracion/_components/resto-data", () => ({
  patchRestaurant: (...a: unknown[]) => patchRestaurant(...a),
  patchProfile: (...a: unknown[]) => patchProfile(...a),
  readProfile: (...a: unknown[]) => readProfile(...a),
}));
vi.mock("@/lib/menu-photo", () => ({
  shrinkPhoto: vi.fn(),
  uploadMenuPhoto: vi.fn(),
  removeMenuPhoto: vi.fn(),
  menuPhotoInUse: vi.fn(),
}));
vi.mock("@/lib/catalogo", () => ({ regenerateCatalogToken: vi.fn() }));
vi.mock("@/lib/supabase/client", () => ({ supabase: vi.fn() }));
vi.mock("@/lib/store", () => ({
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  useErp: Object.assign(
    (sel: (s: unknown) => unknown) => sel({ profile: { businessId: "b1" }, business: { name: "La Fonda QA", catalogToken: "tok" } }),
    { getState: () => ({ profile: { businessId: "b1" } }) },
  ),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
// jsdom no trae estos: los usan FilterChips y las miniaturas.
window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

import DisenoPage from "./page";

const menu = {
  categories: [{ id: "c-tacos", name: "Tacos", sort: 1 }, { id: "c-bebidas", name: "Bebidas", sort: 2 }],
  items: [{ id: "i1", categoryId: "c-tacos", name: "Taco al pastor", description: "", price: 25, photo: null, available: true, sort: 1, modifiers: [] }],
};
const palette = { background: "#808080", card: "#ffffff", text: "#000000", accent: "#b8892b" };

describe("Diseño del menú", () => {
  beforeEach(() => {
    getRestaurantSettings.mockResolvedValue({ welcome: "Pásale", design: { cover: null, palette } });
    readProfile.mockResolvedValue({ logoUrl: null, accentColor: "#0f766e" });
    listMenu.mockResolvedValue(menu);
    setMenuOrder.mockResolvedValue(undefined);
    patchRestaurant.mockResolvedValue(undefined);
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it("con un color ilegible no deja guardar y lo dice", async () => {
    render(<DisenoPage />);
    fireEvent.change(await screen.findByLabelText("Color de texto"), { target: { value: "#888888" } });
    expect(screen.getByText("El texto no se lee sobre el fondo")).toBeTruthy();
    expect((screen.getByRole("button", { name: /Guardar cambios/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("subir una categoría guarda el nuevo orden", async () => {
    render(<DisenoPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Subir Bebidas" }));
    await waitFor(() => expect(setMenuOrder).toHaveBeenCalledWith("categorias", ["c-bebidas", "c-tacos"]));
  });

  it("la vista previa muestra la descripción sin guardar", async () => {
    render(<DisenoPage />);
    fireEvent.change(await screen.findByLabelText("Descripción"), { target: { value: "Cocina de la abuela" } });
    expect(screen.getByTestId("vista-previa").textContent).toContain("Cocina de la abuela");
    expect(patchRestaurant).not.toHaveBeenCalled();
  });

  it("en celular la vista previa va antes que los ajustes", async () => {
    render(<DisenoPage />);
    const fold = await screen.findByRole("button", { name: /vista previa/i });
    // El orden del DOM es el del celular; desde lg el CSS la pasa a la derecha.
    expect(fold.compareDocumentPosition(screen.getByText("Marca")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId("vista-previa").compareDocumentPosition(screen.getByText("Marca")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("sin paleta la vista previa se ve en el tema oscuro, el que ve el comensal; con paleta no", async () => {
    getRestaurantSettings.mockResolvedValue({ welcome: "", design: { cover: null, palette: null } });
    const { unmount } = render(<DisenoPage />);
    expect((await screen.findByTestId("vista-previa")).classList.contains("dark")).toBe(true);
    unmount();
    getRestaurantSettings.mockResolvedValue({ welcome: "", design: { cover: null, palette } });
    render(<DisenoPage />);
    expect((await screen.findByTestId("vista-previa")).classList.contains("dark")).toBe(false);
  });

  it("si falla la carga inicial muestra el error y deja reintentar", async () => {
    getRestaurantSettings.mockRejectedValueOnce(new Error("sin red"));
    render(<DisenoPage />);
    expect(await screen.findByText("sin red")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(await screen.findByLabelText("Descripción")).toBeTruthy();
  });

  it("una paleta mal formada en la base se ignora y el panel abre", async () => {
    getRestaurantSettings.mockResolvedValue({ welcome: "", design: { cover: null, palette: { background: "#ffffff", card: "#f5f5f4", text: "zzz" } } });
    render(<DisenoPage />);
    expect(await screen.findByRole("button", { name: "Personalizar colores" })).toBeTruthy();
  });

  it("mientras se publica un movimiento las flechas quedan desactivadas", async () => {
    let done: () => void = () => {};
    setMenuOrder.mockReturnValue(new Promise<void>((r) => { done = r; }));
    render(<DisenoPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Subir Bebidas" }));
    // Bebidas ya quedó primera: su flecha de bajar estaría activa si no hubiera un movimiento en vuelo.
    await waitFor(() => expect((screen.getByRole("button", { name: "Bajar Bebidas" }) as HTMLButtonElement).disabled).toBe(true));
    done();
    await waitFor(() => expect((screen.getByRole("button", { name: "Bajar Bebidas" }) as HTMLButtonElement).disabled).toBe(false));
  });

  it("guardar manda descripción y diseño", async () => {
    render(<DisenoPage />);
    fireEvent.change(await screen.findByLabelText("Descripción"), { target: { value: "Nueva" } });
    fireEvent.click(screen.getByRole("button", { name: /Guardar cambios/ }));
    await waitFor(() => expect(patchRestaurant).toHaveBeenCalledWith({ welcome: "Nueva", design: { cover: null, palette } }));
  });
});
