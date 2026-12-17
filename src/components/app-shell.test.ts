import { describe, expect, it } from "vitest";
import { isBare } from "./app-shell";

describe("isBare", () => {
  it("las rutas públicas y la cuenta del dueño van sin el marco de la app", () => {
    for (const p of ["/login", "/admin", "/negocios", "/negocios/x", "/m/abc", "/c/abc", "/carta/abc"]) expect(isBare(p)).toBe(true);
  });

  it("las pantallas del negocio llevan el marco", () => {
    for (const p of ["/", "/menu", "/pos", "/mesas", "/cartas", "/configuracion"]) expect(isBare(p)).toBe(false);
  });
});
