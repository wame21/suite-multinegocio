import { describe, expect, it } from "vitest";
import { contrast, paletteErrors, paletteVars, suggestPalette } from "./menu-palette";

describe("contrast", () => {
  it("da 21 entre negro y blanco y 1 entre iguales", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 1);
    expect(contrast("#777777", "#777777")).toBe(1);
  });
});

describe("paletteErrors", () => {
  it("la paleta sugerida no tiene errores", () => {
    expect(paletteErrors(suggestPalette(null))).toEqual([]);
  });
  it("avisa texto ilegible sobre el fondo", () => {
    expect(paletteErrors({ ...suggestPalette(null), text: "#999999", background: "#888888" })).toContain("El texto no se lee sobre el fondo");
  });
  it("avisa texto ilegible sobre las tarjetas", () => {
    const p = suggestPalette(null);
    expect(paletteErrors({ ...p, card: p.text })).toContain("El texto no se lee sobre las tarjetas");
  });
});

describe("suggestPalette", () => {
  it("usa el acento del negocio o el dorado", () => {
    expect(suggestPalette("#e11d48").accent).toBe("#e11d48");
    expect(suggestPalette(null)).toEqual({ background: "#ffffff", card: "#f5f5f4", text: "#1c1917", accent: "#b8892b" });
  });
});

describe("paletteVars", () => {
  const light = suggestPalette("#ffd400");
  const dark = { background: "#111111", card: "#1c1c1c", text: "#f5f5f5", accent: "#e11d48" };

  it.each([
    ["clara con amarillo", light],
    ["oscura", dark],
  ])("paleta %s: precios, botón y texto tenue se leen", (_n, p) => {
    const vars = paletteVars(p);
    expect(contrast(vars["--gold"], p.card)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(vars["--primary-foreground"], p.accent)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(vars["--muted-foreground"], p.background)).toBeGreaterThanOrEqual(4.5);
  });

  it.each([
    ["clara", suggestPalette("#ffd400")],
    ["oscura", { background: "#111111", card: "#1c1c1c", text: "#f5f5f5", accent: "#e11d48" }],
  ])("paleta %s: éxito, aviso y error se leen sobre fondo y tarjeta", (_n, p) => {
    const vars = paletteVars(p);
    for (const k of ["--success", "--warning", "--destructive"]) {
      expect(contrast(vars[k], p.background), `${k} sobre el fondo`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(vars[k], p.card), `${k} sobre la tarjeta`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("el dorado se lee también sobre el fondo cuando difiere de las tarjetas", () => {
    for (const p of [
      { background: "#e5e5e5", card: "#ffffff", text: "#111111", accent: "#f97316" },
      { background: "#2a2a2a", card: "#111111", text: "#f5f5f5", accent: "#7c3aed" },
    ]) {
      const gold = paletteVars(p)["--gold"];
      expect(contrast(gold, p.background)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(gold, p.card)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("el texto sobre un acento de luminancia media llega a 4.5", () => {
    const p = { ...suggestPalette("#777777") };
    expect(contrast(paletteVars(p)["--primary-foreground"], "#777777")).toBeGreaterThanOrEqual(4.5);
  });

  it("reemplaza el vidrio y toma fondo y texto de la paleta", () => {
    const vars = paletteVars(light);
    expect(vars["--background"]).toBe("#ffffff");
    expect(vars["--card"]).toBe("#f5f5f4");
    expect(vars["--foreground"]).toBe(light.text);
    expect(vars["--backdrop"]).toBe("none");
    expect(vars["--glass-sheen"]).toBe("none");
    expect(vars["--glass-shadow"]).toBe("none");
  });
});
