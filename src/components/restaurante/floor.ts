import type { TableShape } from "@/lib/restaurant";

// Geometría del plano del salón. Cada área (Terraza, Salón…) es un lienzo de CANVAS.w × CANVAS.h unidades;
// x, y son el centro de la mesa. Las mesas sin posición (null) se acomodan solas hasta que el dueño las mueve.

export type { TableShape };

export const CANVAS = { w: 1000, h: 700 };
export const GRID = 10;

const SIZE: Record<TableShape, { w: number; h: number }> = {
  cuadrada: { w: 90, h: 90 },
  redonda: { w: 90, h: 90 },
  horizontal: { w: 150, h: 90 },
  vertical: { w: 90, h: 150 },
};
export const shapeSize = (shape: TableShape) => SIZE[shape];

export interface Point {
  x: number;
  y: number;
}
type Placed = Point & { shape: TableShape };

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** Donde queda una mesa al soltarla: en la cuadrícula y completa dentro del salón. */
export function placeTable(x: number, y: number, shape: TableShape): Point {
  const { w, h } = SIZE[shape];
  const snap = (v: number) => Math.round(v / GRID) * GRID;
  return { x: clamp(snap(x), w / 2, CANVAS.w - w / 2), y: clamp(snap(y), h / 2, CANVAS.h - h / 2) };
}

// Lugares para acomodar mesas sin posición: renglones de izquierda a derecha, de `cols` columnas (a lo más 6).
const MAX_COLS = 6;
function slots(cols: number): Point[] {
  const out: Point[] = [];
  for (let y = 80; y + 45 <= CANVAS.h; y += 140) for (let i = 0; i < Math.min(cols, MAX_COLS); i++) out.push({ x: 85 + 150 * i, y });
  return out;
}

const MARGIN = 20;
function overlaps(a: Placed, b: Placed) {
  const sa = SIZE[a.shape];
  const sb = SIZE[b.shape];
  return Math.abs(a.x - b.x) < (sa.w + sb.w) / 2 + MARGIN && Math.abs(a.y - b.y) < (sa.h + sb.h) / 2 + MARGIN;
}

/** Primer lugar libre para una mesa cuadrada; si el salón está lleno, el centro. */
export function freeSpot(placed: Placed[], cols = MAX_COLS): Point {
  const free = (s: Point) => !placed.some((p) => overlaps({ ...s, shape: "cuadrada" }, p));
  // Si el bloque compacto ya se llenó, se usan las columnas completas antes que el centro.
  return slots(cols).find(free) ?? slots(MAX_COLS).find(free) ?? { x: CANVAS.w / 2, y: CANVAS.h / 2 };
}

/**
 * Posición de cada mesa del área: las colocadas se quedan; las demás, en orden, al siguiente lugar libre.
 * Las que se acomodan solas quedan en bloque (unas columnas según cuántas mesas hay), no en una tira a lo ancho:
 * así el encuadre del mesero es compacto y en el celular las mesas se ven grandes.
 */
export function layoutArea(tables: { id: string; x: number | null; y: number | null; shape: TableShape }[]): Map<string, Point> {
  const cols = Math.min(MAX_COLS, Math.max(2, Math.ceil(Math.sqrt(tables.length * 1.6))));
  const out = new Map<string, Point>();
  const taken: Placed[] = [];
  for (const t of tables) {
    if (t.x === null || t.y === null) continue;
    out.set(t.id, { x: t.x, y: t.y });
    taken.push({ x: t.x, y: t.y, shape: t.shape });
  }
  for (const t of tables) {
    if (out.has(t.id)) continue;
    const p = freeSpot(taken, cols);
    out.set(t.id, p);
    taken.push({ ...p, shape: t.shape });
  }
  return out;
}

const PAD = 40;
const MIN = { w: 400, h: 280 };

/** Recuadro que ve el mesero: sus mesas con margen, de un tamaño mínimo y siempre dentro del salón. */
export function fitBox(items: Placed[]): { x: number; y: number; w: number; h: number } {
  if (!items.length) return { x: 0, y: 0, ...CANVAS };
  const axis = (lo: number, hi: number, min: number, limit: number) => {
    let a = lo - PAD;
    let b = hi + PAD;
    if (b - a < min) {
      const mid = (a + b) / 2;
      a = mid - min / 2;
      b = mid + min / 2;
    }
    if (a < 0) [a, b] = [0, b - a];
    if (b > limit) [a, b] = [a - (b - limit), limit];
    return [Math.max(0, a), b];
  };
  const [x0, x1] = axis(Math.min(...items.map((i) => i.x - SIZE[i.shape].w / 2)), Math.max(...items.map((i) => i.x + SIZE[i.shape].w / 2)), MIN.w, CANVAS.w);
  const [y0, y1] = axis(Math.min(...items.map((i) => i.y - SIZE[i.shape].h / 2)), Math.max(...items.map((i) => i.y + SIZE[i.shape].h / 2)), MIN.h, CANVAS.h);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
