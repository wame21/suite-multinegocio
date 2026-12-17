import { describe, expect, it } from "vitest";
import { metadata } from "./layout";

describe("metadata de la carta", () => {
  it("la vista previa al compartir describe un menú, no la boutique del layout raíz", () => {
    expect(metadata.description).toMatch(/menú/i);
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });
});
