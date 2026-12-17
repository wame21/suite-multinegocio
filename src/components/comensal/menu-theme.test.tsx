// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MenuTheme } from "./menu-theme";

const p = { background: "#101010", card: "#1c1c1c", text: "#f5f5f5", accent: "#d4a017" };
const root = () => document.documentElement.style;

describe("MenuTheme", () => {
  afterEach(cleanup);

  it("escribe la paleta en <html> y la quita al desmontar", () => {
    const { unmount } = render(<MenuTheme palette={p} />);
    expect(root().getPropertyValue("--background")).toBe(p.background);
    expect(root().getPropertyValue("color-scheme")).toBe("dark");
    unmount();
    expect(root().getPropertyValue("--background")).toBe("");
    expect(root().getPropertyValue("color-scheme")).toBe("");
  });

  it("un fondo claro pide esquema claro", () => {
    render(<MenuTheme palette={{ ...p, background: "#ffffff", text: "#111111", card: "#f0f0f0" }} />);
    expect(root().getPropertyValue("color-scheme")).toBe("light");
  });

  it("al desmontar devuelve el color-scheme que había puesto otro (next-themes)", () => {
    root().colorScheme = "dark";
    const { unmount } = render(<MenuTheme palette={{ ...p, background: "#ffffff", text: "#111111", card: "#f0f0f0" }} />);
    expect(root().colorScheme).toBe("light");
    unmount();
    expect(root().colorScheme).toBe("dark");
    root().colorScheme = "";
  });

  it("sin paleta no toca nada", () => {
    render(<MenuTheme palette={null} />);
    expect(root().getPropertyValue("--background")).toBe("");
    expect(root().getPropertyValue("color-scheme")).toBe("");
  });
});
