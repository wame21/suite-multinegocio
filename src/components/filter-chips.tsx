"use client";

import type { ReactNode } from "react";
import { boxStyle, slidingIndicator, useActiveBox } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

export type FilterChipOption<T extends string> = { value: T; label: ReactNode; icon?: ReactNode };

/** Fila de chips de selección única; el resaltado se desliza a la opción elegida (también entre renglones si hace wrap). */
export function FilterChips<T extends string>({
  options,
  value,
  onChange,
  className,
}: {
  options: FilterChipOption<T>[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
}) {
  const [ref, box] = useActiveBox<HTMLDivElement>('[aria-pressed="true"]');
  return (
    <div ref={ref} className={cn("relative flex flex-wrap gap-1.5", className)}>
      {box && <span aria-hidden style={boxStyle(box)} className={cn(slidingIndicator, "rounded-full bg-foreground")} />}
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(o.value)}
            className={cn(
              "relative inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors duration-300",
              active ? "border-transparent text-background" : "hover:bg-muted",
            )}
          >
            {o.icon}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
