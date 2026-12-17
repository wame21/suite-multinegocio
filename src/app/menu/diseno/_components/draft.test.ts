import { describe, expect, it } from "vitest";
import type { MenuCategory, MenuItem } from "@/lib/restaurant";
import { moveId, previewMenu, validateDraft } from "./draft";

describe("validateDraft", () => {
  it("avisa de una descripción de más de 300 caracteres", () => {
    expect(validateDraft({ welcome: "x".repeat(301), cover: null, palette: null })).toEqual(["La descripción admite hasta 300 caracteres"]);
    expect(validateDraft({ welcome: "x".repeat(300), cover: null, palette: null })).toEqual([]);
  });

  it("avisa del contraste de la paleta", () => {
    const palette = { background: "#808080", card: "#ffffff", text: "#888888", accent: "#b8892b" };
    expect(validateDraft({ welcome: "", cover: null, palette })).toContain("El texto no se lee sobre el fondo");
  });
});

describe("moveId", () => {
  it("mueve un lugar y no se sale de los bordes", () => {
    expect(moveId(["a", "b", "c"], "c", -1)).toEqual(["a", "c", "b"]);
    expect(moveId(["a", "b", "c"], "a", 1)).toEqual(["b", "a", "c"]);
    expect(moveId(["a", "b"], "a", -1)).toEqual(["a", "b"]);
    expect(moveId(["a", "b"], "b", 1)).toEqual(["a", "b"]);
  });
});

describe("previewMenu", () => {
  const cats: MenuCategory[] = [{ id: "c2", name: "Bebidas", sort: 2 }, { id: "c1", name: "Tacos", sort: 1 }, { id: "c3", name: "Postres", sort: 3 }];
  const item = (id: string, categoryId: string, name: string, sort: number, available = true): MenuItem =>
    ({ id, categoryId, name, description: "", price: 10, photo: null, available, sort, modifiers: [] });

  it("deja solo los disponibles, por sort y luego por nombre", () => {
    const menu = previewMenu(cats, [item("i1", "c1", "Pastor", 2), item("i2", "c1", "Bistec", 2), item("i3", "c1", "Agotado", 0, false), item("i4", "c1", "Campechano", 1)]);
    expect(menu.map((c) => c.id)).toEqual(["c1", "c2", "c3"]);
    expect(menu[0].items.map((i) => i.id)).toEqual(["i4", "i2", "i1"]);
  });

  it("una categoría sin disponibles queda con items vacío", () => {
    const menu = previewMenu(cats, [item("i1", "c2", "Agua", 0, false)]);
    expect(menu.find((c) => c.id === "c2")?.items).toEqual([]);
  });
});
