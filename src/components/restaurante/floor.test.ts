import { describe, expect, it } from "vitest";
import { fitBox, freeSpot, layoutArea, placeTable } from "./floor";

// Lienzo de 1000 × 700; cuadrada y redonda miden 90 × 90, horizontal 150 × 90 y vertical 90 × 150 (x, y = centro).
describe("plano del salón", () => {
  it("al soltar una mesa la ajusta a la cuadrícula de 10", () => {
    expect(placeTable(123, 456, "cuadrada")).toEqual({ x: 120, y: 460 });
  });

  it("no deja que una mesa quede fuera del salón", () => {
    expect(placeTable(-50, 10, "cuadrada")).toEqual({ x: 45, y: 45 });
    expect(placeTable(990, 690, "horizontal")).toEqual({ x: 925, y: 655 });
    expect(placeTable(500, 690, "vertical")).toEqual({ x: 500, y: 625 });
  });

  it("respeta la posición de las mesas ya colocadas", () => {
    const pos = layoutArea([{ id: "a", x: 300, y: 200, shape: "redonda" }]);
    expect(pos.get("a")).toEqual({ x: 300, y: 200 });
  });

  it("acomoda en orden las mesas sin posición, de izquierda a derecha", () => {
    const pos = layoutArea([
      { id: "a", x: null, y: null, shape: "cuadrada" },
      { id: "b", x: null, y: null, shape: "cuadrada" },
    ]);
    expect(pos.get("a")).toEqual({ x: 85, y: 80 });
    expect(pos.get("b")).toEqual({ x: 235, y: 80 });
  });

  it("seis mesas sin posición quedan en bloque (4 + 2), no en una tira que en el celular se ve diminuta", () => {
    const pos = layoutArea(["a", "b", "c", "d", "e", "f"].map((id) => ({ id, x: null, y: null, shape: "cuadrada" as const })));
    expect([...pos.values()]).toEqual([
      { x: 85, y: 80 }, { x: 235, y: 80 }, { x: 385, y: 80 }, { x: 535, y: 80 },
      { x: 85, y: 220 }, { x: 235, y: 220 },
    ]);
  });

  it("no encima una mesa sin posición sobre una ya colocada", () => {
    const pos = layoutArea([
      { id: "colocada", x: 90, y: 85, shape: "cuadrada" },
      { id: "nueva", x: null, y: null, shape: "cuadrada" },
    ]);
    expect(pos.get("nueva")).toEqual({ x: 235, y: 80 });
  });

  it("una mesa nueva va al primer lugar libre", () => {
    expect(freeSpot([])).toEqual({ x: 85, y: 80 });
    expect(freeSpot([{ x: 85, y: 80, shape: "cuadrada" }])).toEqual({ x: 235, y: 80 });
  });

  it("si el bloque compacto ya está lleno, usa las columnas completas antes que encimar en el centro", () => {
    const full = [80, 220, 360, 500, 640].flatMap((y) => [{ x: 85, y, shape: "cuadrada" as const }, { x: 235, y, shape: "cuadrada" as const }]);
    expect(freeSpot(full, 2)).toEqual({ x: 385, y: 80 });
  });

  it("encuadra al mesero en sus mesas, con un tamaño mínimo para que no se vean gigantes", () => {
    expect(fitBox([{ x: 500, y: 300, shape: "cuadrada" }])).toEqual({ x: 300, y: 160, w: 400, h: 280 });
  });

  it("el encuadre nunca se sale del salón", () => {
    const box = fitBox([
      { x: 85, y: 80, shape: "cuadrada" },
      { x: 835, y: 640, shape: "cuadrada" },
    ]);
    expect(box).toEqual({ x: 0, y: 0, w: 920, h: 700 });
  });

  it("junto a una orilla recorre el encuadre hacia adentro en vez de achicarlo", () => {
    expect(fitBox([{ x: 40, y: 40, shape: "cuadrada" }])).toEqual({ x: 0, y: 0, w: 400, h: 280 });
  });

  it("sin mesas muestra el salón completo", () => {
    expect(fitBox([])).toEqual({ x: 0, y: 0, w: 1000, h: 700 });
  });
});
