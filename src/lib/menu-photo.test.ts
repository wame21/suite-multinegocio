import { afterEach, describe, expect, it, vi } from "vitest";
import { fitWithin, menuPhotoPath, shrinkPhoto } from "./menu-photo";

describe("fitWithin", () => {
  it("achica al lado mayor de 1600 sin deformar y nunca agranda", () => {
    expect(fitWithin(4000, 3000)).toEqual({ width: 1600, height: 1200 });
    expect(fitWithin(3000, 4000)).toEqual({ width: 1200, height: 1600 });
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
    expect(fitWithin(16000, 5)).toEqual({ width: 1600, height: 1 });
  });
});

describe("menuPhotoPath", () => {
  it("solo reconoce fotos del bucket platillos", () => {
    expect(menuPhotoPath("https://x.supabase.co/storage/v1/object/public/platillos/b1/a.jpg")).toBe("b1/a.jpg");
    expect(menuPhotoPath("https://x.supabase.co/storage/v1/object/public/platillos/b1/a.jpg?v=2")).toBe("b1/a.jpg");
    expect(menuPhotoPath("https://x.supabase.co/storage/v1/object/public/logos/b1/a.jpg")).toBeUndefined();
    expect(menuPhotoPath("https://otro.com/taco.jpg")).toBeUndefined();
    expect(menuPhotoPath(null)).toBeUndefined();
  });
});

describe("shrinkPhoto", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("pinta fondo blanco antes de la foto (un PNG transparente no sale negro) y respeta la orientación", async () => {
    const calls: string[] = [];
    const ctx = {
      set fillStyle(v: string) { calls.push(`fillStyle ${v}`); },
      fillRect: () => calls.push("fillRect"),
      drawImage: () => calls.push("drawImage"),
    };
    const canvas = { width: 0, height: 0, getContext: () => ctx, toBlob: (cb: (b: Blob) => void, type: string) => cb(new Blob(["x"], { type })) };
    const bitmap = vi.fn(async () => ({ width: 4000, height: 3000, close: () => {} }));
    vi.stubGlobal("createImageBitmap", bitmap);
    vi.stubGlobal("document", { createElement: () => canvas });

    const blob = await shrinkPhoto(new File(["x"], "bebida.png", { type: "image/png" }));

    expect(blob.type).toBe("image/jpeg");
    expect(canvas).toMatchObject({ width: 1600, height: 1200 });
    expect(calls).toEqual(["fillStyle #fff", "fillRect", "drawImage"]);
    expect(bitmap).toHaveBeenCalledWith(expect.any(File), { imageOrientation: "from-image" });
  });
});
