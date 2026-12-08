"use client";

import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { cn } from "@/lib/utils";
import { CANVAS, fitBox, GRID, placeTable, shapeSize, type Point, type TableShape } from "./floor";

export interface MapItem {
  id: string;
  name: string;
  shape: TableShape;
  x: number;
  y: number;
  /** Clase de color de texto (text-success…): pinta la mesa con ese color. */
  tone: string;
  /** Texto corto bajo el nombre ("Llama", "Listo"…). */
  caption?: string;
  pulse?: boolean;
  /** Mesa sin colocar todavía (editor): contorno punteado. */
  dashed?: boolean;
}

/** "Mesa 4" → "4": en la mesa solo cabe lo que la distingue. */
const shortName = (name: string) => name.replace(/^mesa\s+/i, "");

/**
 * Plano de un área. Sin `onMove` es la vista del mesero: encuadra sus mesas y se toca para ver el detalle.
 * Con `onMove` es el editor del dueño: salón completo con cuadrícula; las mesas se arrastran (o se mueven con las flechas).
 */
export function FloorMap({ items, label, selected, onSelect, onMove, className }: {
  items: MapItem[];
  label: string;
  selected?: string | null;
  onSelect?: (id: string) => void;
  onMove?: (id: string, p: Point) => void;
  className?: string;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<{ id: string; dx: number; dy: number; x: number; y: number; moved: boolean } | null>(null);
  const editing = !!onMove;
  const box = editing ? { x: 0, y: 0, ...CANVAS } : fitBox(items);

  const toSvg = (e: PointerEvent) => {
    const svg = ref.current!;
    const pt = svg.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    return pt.matrixTransform(svg.getScreenCTM()!.inverse());
  };

  const down = (e: PointerEvent<SVGGElement>, it: MapItem) => {
    if (!editing) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = toSvg(e);
    setDrag({ id: it.id, dx: p.x - it.x, dy: p.y - it.y, x: it.x, y: it.y, moved: false });
  };
  const move = (e: PointerEvent<SVGGElement>, it: MapItem) => {
    if (drag?.id !== it.id) return;
    const p = toSvg(e);
    const next = placeTable(p.x - drag.dx, p.y - drag.dy, it.shape);
    setDrag({ ...drag, ...next, moved: drag.moved || next.x !== it.x || next.y !== it.y });
  };
  const up = (it: MapItem) => {
    if (drag?.id !== it.id) return;
    if (drag.moved) onMove?.(it.id, { x: drag.x, y: drag.y });
    onSelect?.(it.id);
    setDrag(null);
  };
  const key = (e: KeyboardEvent, it: MapItem) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onSelect?.(it.id);
      return;
    }
    const step: Record<string, [number, number]> = { ArrowLeft: [-GRID, 0], ArrowRight: [GRID, 0], ArrowUp: [0, -GRID], ArrowDown: [0, GRID] };
    if (!editing || !step[e.key]) return;
    e.preventDefault();
    onMove?.(it.id, placeTable(it.x + step[e.key][0], it.y + step[e.key][1], it.shape));
  };

  return (
    <svg
      ref={ref}
      viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`}
      role="group"
      aria-label={label}
      className={cn("h-auto w-full select-none rounded-2xl bg-muted/30 ring-1 ring-border", editing && "touch-none", className)}
    >
      {editing && (
        <>
          <defs>
            <pattern id="plano-cuadricula" width={50} height={50} patternUnits="userSpaceOnUse">
              <path d="M 50 0 L 0 0 0 50" fill="none" stroke="currentColor" strokeOpacity={0.08} strokeWidth={1} />
            </pattern>
          </defs>
          <rect width={CANVAS.w} height={CANVAS.h} fill="url(#plano-cuadricula)" className="text-foreground" />
        </>
      )}
      {items.map((it) => {
        const at = drag?.id === it.id ? drag : it;
        const { w, h } = shapeSize(it.shape);
        const isSel = selected === it.id;
        const name = shortName(it.name);
        const body = {
          fill: "currentColor",
          fillOpacity: isSel ? 0.28 : 0.14,
          stroke: "currentColor",
          strokeWidth: isSel ? 6 : 3,
          strokeDasharray: it.dashed ? "8 6" : undefined,
        };
        return (
          <g
            key={it.id}
            transform={`translate(${at.x} ${at.y})`}
            role="button"
            tabIndex={0}
            aria-label={`${it.name}${it.caption ? `, ${it.caption}` : ""}`}
            aria-pressed={isSel}
            className={cn("outline-none focus-visible:[&>:first-child]:stroke-ring", editing ? "cursor-grab active:cursor-grabbing" : "cursor-pointer", it.tone, it.pulse && "animate-pulse")}
            onPointerDown={(e) => down(e, it)}
            onPointerMove={(e) => move(e, it)}
            onPointerUp={() => up(it)}
            onPointerCancel={() => setDrag(null)}
            onClick={() => !editing && onSelect?.(it.id)}
            onKeyDown={(e) => key(e, it)}
          >
            {it.shape === "redonda" ? <circle r={w / 2} {...body} /> : <rect x={-w / 2} y={-h / 2} width={w} height={h} rx={12} {...body} />}
            <text y={it.caption ? -2 : 9} textAnchor="middle" className="fill-foreground font-semibold" fontSize={name.length > 4 ? 19 : 28}>
              {name}
            </text>
            {it.caption && (
              <text y={24} textAnchor="middle" fill="currentColor" fontSize={18} fontWeight={700}>
                {it.caption}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}
