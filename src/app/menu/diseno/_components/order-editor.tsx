"use client";

import { ArrowDown, ArrowUp, ChevronRight } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { MenuCategory, MenuItem } from "@/lib/restaurant";
import { cn } from "@/lib/utils";
import { bySort, moveId } from "./draft";

/** Orden de categorías y, al abrir una, de sus platillos; cada movimiento avisa con la lista de ids ya en el orden nuevo. */
export function OrderEditor({ categories, items, busy = false, onChange }: {
  categories: MenuCategory[];
  items: MenuItem[];
  /** Hay un movimiento publicándose: las flechas esperan para no cruzar dos peticiones. */
  busy?: boolean;
  onChange: (kind: "categorias" | "platillos", ids: string[]) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const cats = [...categories].sort(bySort);
  if (cats.length === 0) return <p className="text-sm text-muted-foreground">Aún no hay categorías.</p>;

  return (
    <ul className="grid gap-1">
      {cats.map((c, i) => {
        const dishes = items.filter((d) => d.categoryId === c.id).sort(bySort);
        return (
          <li key={c.id} className="rounded-xl border">
            <Row
              label={c.name}
              first={i === 0 || busy}
              last={i === cats.length - 1 || busy}
              onMove={(dir) => onChange("categorias", moveId(cats.map((x) => x.id), c.id, dir))}
            >
              <Button variant="ghost" size="icon-sm" aria-label={`Platillos de ${c.name}`} aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? null : c.id)}>
                <ChevronRight className={cn("transition-transform", open === c.id && "rotate-90")} />
              </Button>
            </Row>
            {open === c.id && (
              <ul className="grid gap-1 border-t p-2 pl-6">
                {dishes.length === 0 && <li className="text-xs text-muted-foreground">Sin platillos.</li>}
                {dishes.map((d, j) => (
                  <li key={d.id}>
                    <Row label={d.name} first={j === 0 || busy} last={j === dishes.length - 1 || busy} onMove={(dir) => onChange("platillos", moveId(dishes.map((x) => x.id), d.id, dir))} />
                  </li>
                ))}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Row({ label, first, last, onMove, children }: { label: string; first: boolean; last: boolean; onMove: (dir: -1 | 1) => void; children?: ReactNode }) {
  return (
    <div className="flex items-center gap-1 px-2 py-1">
      <span className="min-w-0 grow truncate text-sm">{label}</span>
      {children}
      <Button variant="ghost" size="icon-sm" aria-label={`Subir ${label}`} disabled={first} onClick={() => onMove(-1)}><ArrowUp /></Button>
      <Button variant="ghost" size="icon-sm" aria-label={`Bajar ${label}`} disabled={last} onClick={() => onMove(1)}><ArrowDown /></Button>
    </div>
  );
}
