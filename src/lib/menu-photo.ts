import { supabase } from "@/lib/supabase/client";
import { newId } from "@/lib/utils";

// Fotos de platillos: bucket público `platillos`, ruta {business_id}/{id}.jpg (ver 20261209000100_fotos_platillos_y_carta.sql).
const BUCKET = "platillos";
const MAX_SIDE = 1600;
const UNREADABLE = "No se pudo leer la imagen; usa JPG o PNG";

/** Medidas para que el lado mayor no pase de `max`, sin deformar ni agrandar. */
export function fitWithin(width: number, height: number, max = MAX_SIDE): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Ruta dentro del bucket si la URL es de `platillos`; las fotos externas de antes no se tocan. */
export const menuPhotoPath = (url: string | null) => url?.split(`/${BUCKET}/`)[1]?.split("?")[0];

/** Achica a JPEG: una foto de celular pesa varios MB y el comensal la baja con datos móviles. */
export async function shrinkPhoto(file: File): Promise<Blob> {
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const { width, height } = fitWithin(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d")!;
    // JPEG no tiene transparencia: sin fondo, un PNG recortado (bebidas, hamburguesas) sale sobre negro.
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    // JPEG y no WebP: Safari en iPhone no siempre codifica WebP desde un canvas.
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    if (!blob) throw new Error(UNREADABLE);
    return blob;
  } catch {
    throw new Error(UNREADABLE);
  }
}

/** Sube la foto ya achicada y devuelve su URL pública. Nombre nuevo cada vez: nunca se ve una versión vieja del caché. */
export async function uploadMenuPhoto(businessId: string, photo: Blob): Promise<string> {
  const path = `${businessId}/${newId()}.jpg`;
  const { error } = await supabase().storage.from(BUCKET).upload(path, photo, { contentType: "image/jpeg", upsert: false });
  if (error) throw new Error(error.message);
  return supabase().storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
}

/** true si algún platillo ya guarda esta foto (un guardado a medias pudo escribirla); si no se puede saber, true. */
export async function menuPhotoInUse(url: string): Promise<boolean> {
  const { data, error } = await supabase().from("menu_items").select("id").eq("photo", url).limit(1);
  return Boolean(error) || (data?.length ?? 0) > 0;
}

/** Borra una foto del bucket; si falla solo queda un archivo suelto, así que no interrumpe al dueño. */
export async function removeMenuPhoto(url: string | null): Promise<void> {
  const path = menuPhotoPath(url);
  if (path) await supabase().storage.from(BUCKET).remove([path]).catch(() => {});
}
