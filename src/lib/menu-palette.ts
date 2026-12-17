export type Palette = { background: string; card: string; text: string; accent: string };

export function parseHex(hex: string): [number, number, number] {
  const h = hex.length === 4 ? [...hex.slice(1)].map((c) => c + c).join("") : hex.slice(1);
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
}

export const toHex = (rgb: number[]) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;

// Luminancia relativa WCAG.
function lum(rgb: number[]) {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Texto oscuro o claro, el que más contraste dé sobre el color de fondo. */
export function onColor(rgb: number[]) {
  return lum(rgb) > 0.179 ? "oklch(0.14 0.006 75)" : "oklch(0.98 0 0)";
}

/** Relación de contraste WCAG entre dos colores hex (de 1 a 21). */
export function contrast(a: string, b: string) {
  const [x, y] = [lum(parseHex(a)), lum(parseHex(b))];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const MIN = 4.5;

export function paletteErrors(p: Palette) {
  const errors: string[] = [];
  // `!(>=)` y no `<`: un hex inválido da NaN y también debe marcarse.
  if (!(contrast(p.text, p.background) >= MIN)) errors.push("El texto no se lee sobre el fondo");
  if (!(contrast(p.text, p.card) >= MIN)) errors.push("El texto no se lee sobre las tarjetas");
  return errors;
}

export const suggestPalette = (accent: string | null): Palette => ({
  background: "#ffffff",
  card: "#f5f5f4",
  text: "#1c1917",
  accent: accent ?? "#b8892b",
});

const mix = (from: string, to: string, t: number) => {
  const [a, b] = [parseHex(from), parseHex(to)];
  return toHex(a.map((v, i) => v + (b[i] - v) * t));
};

// Texto oscuro o claro, el que más contraste dé sobre `bg`; negro y no #1c1917 para subir el peor caso (acento medio) sobre 4.5.
const readableOn = (bg: string) => (contrast("#000000", bg) >= contrast("#ffffff", bg) ? "#000000" : "#ffffff");

// `base` se acerca al texto de a 10 % hasta leerse sobre fondo y tarjeta; el texto ya cumple ambos (paletteErrors), así que termina.
function legible(base: string, p: Palette) {
  let c = base;
  for (let t = 0; !(contrast(c, p.background) >= MIN && contrast(c, p.card) >= MIN) && t < 10; ) c = mix(base, p.text, ++t / 10);
  return c;
}

/** Variables CSS que reemplazan por completo el tema (vidrio incluido) en el menú del comensal. */
export function paletteVars(p: Palette): Record<string, string> {
  const [r, g, b] = parseHex(p.text);
  const ink = (pct: number) => `rgb(${r} ${g} ${b} / ${pct}%)`;

  const gold = legible(p.accent, p);
  // Estados con el tono según el fondo, no el del tema del navegador (que puede ser el contrario).
  const light = lum(parseHex(p.background)) > 0.179;

  // El texto tenue baja hasta 35 % hacia el fondo, sin dejar de leerse sobre el fondo ni la tarjeta.
  let muted = p.text;
  for (let t = 35; t > 0; t -= 5) {
    const c = mix(p.text, p.background, t / 100);
    if (contrast(c, p.background) >= MIN && contrast(c, p.card) >= MIN) {
      muted = c;
      break;
    }
  }

  return {
    "--background": p.background,
    "--foreground": p.text,
    "--card": p.card,
    "--card-foreground": p.text,
    "--popover": p.card,
    "--popover-foreground": p.text,
    "--secondary": p.card,
    "--secondary-foreground": p.text,
    "--primary": p.accent,
    "--primary-foreground": readableOn(p.accent),
    "--ring": p.accent,
    "--gold": gold,
    "--gold-foreground": readableOn(gold),
    "--success": legible(light ? "#116237" : "#7ce5ac", p),
    "--warning": legible(light ? "#b45309" : "#fbbf24", p),
    "--destructive": legible(light ? "#dc2627" : "#f75c61", p),
    "--muted": ink(8),
    "--muted-foreground": muted,
    "--accent": ink(10),
    "--accent-foreground": p.text,
    "--border": ink(15),
    "--input": ink(18),
    "--backdrop": "none",
    "--glass-sheen": "none",
    "--glass-shadow": "none",
    "--glass-edge": ink(12),
  };
}
