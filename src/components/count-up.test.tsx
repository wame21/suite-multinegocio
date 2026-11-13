// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CountUp } from "./count-up";

const fmt = (n: number) => `$${n}`;
// Primer cuadro: useInView marca "a la vista" (sin IntersectionObserver en jsdom) y React aplica el efecto que arranca el conteo.
const settle = () => act(() => void vi.advanceTimersByTime(20));

describe("CountUp", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // rAF de prueba: un cuadro cada 16 ms con el reloj falso.
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 16));
    vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("empieza en 0, pasa por cifras intermedias y termina exacto en el valor", () => {
    const { container } = render(<CountUp value={1000} format={fmt} />);
    expect(container.textContent).toBe("$0");
    settle();
    act(() => void vi.advanceTimersByTime(300));
    const mid = Number(container.textContent!.slice(1));
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1000);
    act(() => void vi.advanceTimersByTime(2000));
    expect(container.textContent).toBe("$1000");
  });

  it("al cambiar el valor sube desde la cifra anterior, no desde 0", () => {
    const { container, rerender } = render(<CountUp value={1000} format={fmt} />);
    settle();
    act(() => void vi.advanceTimersByTime(2000));
    rerender(<CountUp value={2000} format={fmt} />);
    act(() => void vi.advanceTimersByTime(50));
    expect(Number(container.textContent!.slice(1))).toBeGreaterThanOrEqual(1000);
    act(() => void vi.advanceTimersByTime(2000));
    expect(container.textContent).toBe("$2000");
  });

  it("con reducir movimiento salta directo al valor", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const { container } = render(<CountUp value={750} format={fmt} />);
    settle();
    act(() => void vi.advanceTimersByTime(100));
    expect(container.textContent).toBe("$750");
  });

  it("fuera de la vista se queda en 0 y cuenta hasta que entra a la vista", () => {
    let show: (() => void) | undefined;
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(cb: (entries: { isIntersecting: boolean }[]) => void) {
          show = () => cb([{ isIntersecting: true }]);
        }
        observe() {}
        disconnect() {}
      },
    );
    const { container } = render(<CountUp value={500} format={fmt} />);
    act(() => void vi.advanceTimersByTime(3000));
    expect(container.textContent).toBe("$0");
    act(() => show!());
    act(() => void vi.advanceTimersByTime(3000));
    expect(container.textContent).toBe("$500");
  });
});
