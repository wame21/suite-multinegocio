// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const saveMenuItem = vi.fn();
vi.mock("@/lib/restaurant", () => ({ saveMenuItem: (...args: unknown[]) => saveMenuItem(...args) }));
const shrinkPhoto = vi.fn();
const uploadMenuPhoto = vi.fn();
const removeMenuPhoto = vi.fn();
const menuPhotoInUse = vi.fn();
vi.mock("@/lib/menu-photo", () => ({
  menuPhotoInUse: (...args: unknown[]) => menuPhotoInUse(...args),
  shrinkPhoto: (...args: unknown[]) => shrinkPhoto(...args),
  uploadMenuPhoto: (...args: unknown[]) => uploadMenuPhoto(...args),
  removeMenuPhoto: (...args: unknown[]) => removeMenuPhoto(...args),
}));
vi.mock("@/lib/store", () => ({
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  useErp: (sel: (s: unknown) => unknown) => sel({ profile: { businessId: "b1" } }),
}));
const toastError = vi.fn();
vi.mock("sonner", () => ({ toast: { error: (...args: unknown[]) => toastError(...args), success: vi.fn() } }));

import type { MenuItem } from "@/lib/restaurant";
import { ItemEditor, validateItem } from "./item-editor";

const base = { name: "Taco", description: "", categoryId: "c1", price: "100", cost: "", photo: "", available: true, modifiers: [] };

describe("validateItem", () => {
  it("acepta el costo vacío y pide el precio", () => {
    expect(validateItem(base)).toEqual([]);
    expect(validateItem({ ...base, price: "" })).toEqual(["Escribe el precio"]);
    expect(validateItem({ ...base, price: "abc" })).toEqual(["El precio debe ser un número de 0 o más"]);
    expect(validateItem({ ...base, cost: "-1" })).toEqual(["El costo debe ser un número de 0 o más"]);
  });
});

describe("ItemEditor", () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  const open = (item: MenuItem | null = null, onClose = () => {}) =>
    render(<ItemEditor item={item} categoryId="c1" categories={[{ id: "c1", name: "Tacos", sort: 0 }]} items={[]} cost={0} nextSort={1} onClose={onClose} onSaved={() => {}} />);

  it("los campos empiezan vacíos y el precio se escribe sin un cero delante", () => {
    open();
    const precio = screen.getByLabelText("Precio") as HTMLInputElement;
    const costo = screen.getByLabelText(/Costo/) as HTMLInputElement;
    expect(precio.value).toBe("");
    expect(costo.value).toBe("");
    expect(precio.type).toBe("text");
    fireEvent.change(precio, { target: { value: "100" } });
    expect(precio.value).toBe("100");
  });

  it("guarda sin costo como costo 0", async () => {
    open();
    fireEvent.change(screen.getByLabelText("Nombre"), { target: { value: "Taco" } });
    fireEvent.change(screen.getByLabelText("Precio"), { target: { value: "45.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(saveMenuItem).toHaveBeenCalledOnce());
    expect(saveMenuItem).toHaveBeenCalledWith(expect.objectContaining({ price: 45.5 }), 0);
  });
});

describe("ItemEditor · foto", () => {
  const NEW = "https://s.supabase.co/storage/v1/object/public/platillos/b1/n.jpg";
  const OLD = "https://s.supabase.co/storage/v1/object/public/platillos/b1/viejo.jpg";
  const blob = new Blob(["x"], { type: "image/jpeg" });
  const taco: MenuItem = { id: "i1", categoryId: "c1", name: "Taco", description: "", price: 45, photo: OLD, available: true, sort: 1, modifiers: [] };
  const open = (item: MenuItem | null = null, onClose = () => {}) =>
    render(<ItemEditor item={item} categoryId="c1" categories={[{ id: "c1", name: "Tacos", sort: 0 }]} items={[]} cost={0} nextSort={1} onClose={onClose} onSaved={() => {}} />);
  const pick = () => fireEvent.change(screen.getByLabelText("Foto del platillo"), { target: { files: [new File(["x"], "taco.jpg", { type: "image/jpeg" })] } });
  const fillAndSave = () => {
    fireEvent.change(screen.getByLabelText("Nombre"), { target: { value: "Taco" } });
    fireEvent.change(screen.getByLabelText("Precio"), { target: { value: "45" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
  };

  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    shrinkPhoto.mockResolvedValue(blob);
    uploadMenuPhoto.mockResolvedValue(NEW);
    saveMenuItem.mockResolvedValue({});
    menuPhotoInUse.mockResolvedValue(false);
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it("sube la foto al guardar y guarda su dirección", async () => {
    open();
    pick();
    await waitFor(() => expect(shrinkPhoto).toHaveBeenCalledOnce());
    expect(uploadMenuPhoto).not.toHaveBeenCalled();
    fillAndSave();
    await waitFor(() => expect(saveMenuItem).toHaveBeenCalledOnce());
    expect(uploadMenuPhoto).toHaveBeenCalledWith("b1", blob);
    expect(saveMenuItem).toHaveBeenCalledWith(expect.objectContaining({ photo: NEW }), 0);
    expect(removeMenuPhoto).not.toHaveBeenCalled();
  });

  it("si guardar falla, borra la foto que subió", async () => {
    saveMenuItem.mockRejectedValue(new Error("sin red"));
    open();
    pick();
    await waitFor(() => expect(shrinkPhoto).toHaveBeenCalledOnce());
    fillAndSave();
    await waitFor(() => expect(removeMenuPhoto).toHaveBeenCalledWith(NEW));
    expect(toastError).toHaveBeenCalledWith("sin red");
  });

  it("si guardar falla pero el platillo ya quedó con la foto, no la borra", async () => {
    // saveMenuItem escribe menu_items y luego menu_item_costs: si falla la segunda, el platillo ya apunta a la foto.
    saveMenuItem.mockRejectedValue(new Error("numeric field overflow"));
    menuPhotoInUse.mockResolvedValue(true);
    open();
    pick();
    await waitFor(() => expect(shrinkPhoto).toHaveBeenCalledOnce());
    fillAndSave();
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("numeric field overflow"));
    expect(menuPhotoInUse).toHaveBeenCalledWith(NEW);
    expect(removeMenuPhoto).not.toHaveBeenCalled();
  });

  it("al cambiar la foto borra la anterior", async () => {
    open(taco);
    pick();
    await waitFor(() => expect(shrinkPhoto).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(removeMenuPhoto).toHaveBeenCalledWith(OLD));
    expect(saveMenuItem).toHaveBeenCalledWith(expect.objectContaining({ photo: NEW }), 0);
    expect(removeMenuPhoto).not.toHaveBeenCalledWith(NEW);
  });

  it("Quitar guarda sin foto y borra la anterior", async () => {
    open(taco);
    fireEvent.click(screen.getByRole("button", { name: "Quitar foto" }));
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(saveMenuItem).toHaveBeenCalledWith(expect.objectContaining({ photo: null }), 0));
    await waitFor(() => expect(removeMenuPhoto).toHaveBeenCalledWith(OLD));
    expect(uploadMenuPhoto).not.toHaveBeenCalled();
  });

  it("cancelar no sube nada", async () => {
    const onClose = vi.fn();
    open(null, onClose);
    pick();
    await waitFor(() => expect(shrinkPhoto).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(onClose).toHaveBeenCalled();
    expect(uploadMenuPhoto).not.toHaveBeenCalled();
  });

  it("una imagen que no se puede leer no cambia la foto", async () => {
    shrinkPhoto.mockRejectedValue(new Error("No se pudo leer la imagen; usa JPG o PNG"));
    open();
    pick();
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("No se pudo leer la imagen; usa JPG o PNG"));
    fillAndSave();
    await waitFor(() => expect(saveMenuItem).toHaveBeenCalledOnce());
    expect(uploadMenuPhoto).not.toHaveBeenCalled();
    expect(saveMenuItem).toHaveBeenCalledWith(expect.objectContaining({ photo: null }), 0);
  });
});
