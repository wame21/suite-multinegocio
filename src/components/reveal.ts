"use client";

import { useEffect, useState, type CSSProperties } from "react";

/** "pending": aún no se ve · "now": ya se veía al cargar · "later": entró a la vista al hacer scroll. */
export type InView = "pending" | "now" | "later";

/** Marca un elemento la primera vez que entra a la vista; deja de observarlo después. */
export function useInView<T extends Element>() {
  // Callback ref en estado: el elemento puede montarse después del primer render (tras un loader) y aun así se observa.
  const [el, ref] = useState<T | null>(null);
  const [view, setView] = useState<InView>("pending");
  useEffect(() => {
    if (!el || view !== "pending") return;
    // Sin IntersectionObserver (navegadores viejos, pruebas): se muestra como si ya estuviera a la vista.
    if (typeof IntersectionObserver === "undefined") {
      const id = requestAnimationFrame(() => setView("now"));
      return () => cancelAnimationFrame(id);
    }
    const mounted = performance.now();
    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        // Lo que ya estaba a la vista al cargar llega en el primer aviso (unos ms); lo demás, cuando el usuario baja.
        setView(performance.now() - mounted < 300 ? "now" : "later");
        io.disconnect();
      },
      { rootMargin: "0px 0px -10% 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [el, view]);
  return [ref, view] as const;
}

/**
 * Props para un bloque .rise-in / .rise-stagger (globals.css): su animación espera en pausa hasta que se ve.
 * `base` es el retraso de su fila al cargar la página; si aparece al hacer scroll, se arma sin esperar.
 */
export function useReveal<T extends HTMLElement>(base = 0) {
  const [ref, view] = useInView<T>();
  return { ref, "data-reveal": view, style: { "--rise-base": `${view === "later" ? 0 : base}ms` } as CSSProperties };
}
