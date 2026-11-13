"use client";

import { useEffect, useRef, useState } from "react";
import { useInView } from "@/components/reveal";

const DURATION = 1100;
const easeOut = (t: number) => 1 - (1 - t) ** 3;

/**
 * Cifra que sube hasta `value` cuando entra a la vista: desde 0 la primera vez y desde la cifra anterior cuando cambia
 * (otro periodo, un pedido nuevo). `delay` alinea el conteo con la entrada de su tarjeta al cargar; si aparece al
 * hacer scroll, cuenta casi de inmediato. Con "reducir movimiento" del sistema salta directo al valor final.
 */
export function CountUp({ value, format, delay = 0 }: { value: number; format: (n: number) => string; delay?: number }) {
  const [ref, view] = useInView<HTMLSpanElement>();
  const [shown, setShown] = useState(0);
  const from = useRef(0);

  useEffect(() => {
    if (view === "pending") return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const wait = view === "later" ? 150 : delay;
    const start = from.current;
    let t0: number | null = null;
    let raf = 0;
    const tick = (now: number) => {
      t0 ??= now + wait;
      const k = reduce ? 1 : Math.min(1, Math.max(0, (now - t0) / DURATION));
      from.current = start + (value - start) * easeOut(k);
      setShown(from.current);
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, delay, view]);

  return <span ref={ref}>{format(Math.round(shown))}</span>;
}
