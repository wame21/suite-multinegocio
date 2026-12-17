import { paletteErrors, type Palette } from "@/lib/menu-palette";
import type { CartaMenu, MenuCategory, MenuItem } from "@/lib/restaurant";

export const DESCRIPTION_MAX = 300;
export const HEX = /^#[0-9a-f]{6}$/i;

/** Lo que el dueño edita en el panel y se guarda junto con "Guardar cambios". */
export type Draft = { welcome: string; cover: string | null; palette: Palette | null };

export function validateDraft(d: Draft): string[] {
  const errors: string[] = [];
  if (d.welcome.length > DESCRIPTION_MAX) errors.push(`La descripción admite hasta ${DESCRIPTION_MAX} caracteres`);
  if (d.palette) {
    // Un hex a medias no se puede medir, y la base descartaría la paleta entera.
    if (!Object.values(d.palette).every((c) => HEX.test(c))) errors.push("Cada color debe ser un hex de 6 dígitos, como #1c1917");
    else errors.push(...paletteErrors(d.palette));
  }
  return errors;
}

/** Sube o baja un lugar; en los bordes deja la lista igual. */
export function moveId(ids: string[], id: string, dir: -1 | 1): string[] {
  const from = ids.indexOf(id);
  const to = from + dir;
  if (from < 0 || to < 0 || to >= ids.length) return ids;
  const next = [...ids];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

export const bySort = (a: { sort: number; name: string }, b: { sort: number; name: string }) => a.sort - b.sort || a.name.localeCompare(b.name);

/** El menú como lo ve el comensal: solo disponibles, en el orden de `sort` y luego `name`. */
export function previewMenu(categories: MenuCategory[], items: MenuItem[]): CartaMenu["categories"] {
  return [...categories].sort(bySort).map((c) => ({
    id: c.id,
    name: c.name,
    items: items.filter((i) => i.categoryId === c.id && i.available).sort(bySort),
  }));
}
