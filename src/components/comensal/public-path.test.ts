import { describe, expect, it } from "vitest";
import { isPublicPath } from "./public-path";

describe("isPublicPath", () => {
  it("deja pasar el login y todo lo que cuelga de /m y /c", () => {
    for (const p of ["/login", "/m", "/m/abc", "/m/abc/pedido/xyz", "/c/abc", "/c/abc/solicitud/xyz"]) expect(isPublicPath(p)).toBe(true);
  });

  it("el resto sigue protegido, incluidas rutas que solo empiezan con la letra m", () => {
    for (const p of ["/", "/pos", "/mayoreo", "/mayoreo/nueva", "/mesas", "/negocios", "/admin", "/login/x", "/x/m/abc", "/clientes", "/caja"]) {
      expect(isPublicPath(p)).toBe(false);
    }
  });
});
