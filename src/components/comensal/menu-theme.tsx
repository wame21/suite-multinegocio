"use client";

import { useEffect } from "react";
import { paletteVars, parseHex, type Palette } from "@/lib/menu-palette";

/** Pone la paleta del negocio en <html> mientras la pantalla está montada; sin paleta no toca nada. */
export function MenuTheme({ palette }: { palette: Palette | null }) {
  const key = palette ? JSON.stringify(palette) : "";
  useEffect(() => {
    if (!key) return;
    const p: Palette = JSON.parse(key);
    const style = document.documentElement.style;
    const vars = paletteVars(p);
    const prevScheme = style.colorScheme; // lo pone next-themes: se devuelve tal cual
    for (const [name, value] of Object.entries(vars)) style.setProperty(name, value);
    // Luminancia con gamma (no WCAG): basta para elegir esquema de controles nativos.
    const [r, g, b] = parseHex(p.background);
    style.setProperty("color-scheme", (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.5 ? "light" : "dark");
    return () => {
      Object.keys(vars).forEach((name) => style.removeProperty(name));
      style.colorScheme = prevScheme;
    };
  }, [key]);
  return null;
}
