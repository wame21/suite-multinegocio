// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useReveal } from "./reveal";

function Late({ ready }: { ready: boolean }) {
  const reveal = useReveal<HTMLDivElement>(80);
  if (!ready) return <p>Cargando…</p>;
  return <div data-testid="block" {...reveal} />;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 16));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// Regresión: un bloque que aparece tras un loader (return temprano) se quedaba en "pending", pausado e invisible.
it("observa el bloque aunque se monte después del primer render", () => {
  const { rerender, getByTestId } = render(<Late ready={false} />);
  rerender(<Late ready />);
  expect(getByTestId("block").dataset.reveal).toBe("pending");
  act(() => void vi.advanceTimersByTime(20));
  expect(getByTestId("block").dataset.reveal).toBe("now");
});
