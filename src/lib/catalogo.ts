import { FunctionsHttpError } from "@supabase/supabase-js";
import { useErp } from "@/lib/store";
import { supabase } from "@/lib/supabase/client";

export type CatalogKind = "menudeo" | "mayoreo";
export type CatalogInfo = { kind: CatalogKind; products: number; generatedAt: string };

const PHOTOS_BUCKET = "productos";
const MAX_SIDE = 1200;
const MAX_UPLOAD = 2 * 1024 * 1024; // límite del bucket `productos`
const MAX_SOURCE = 25 * 1024 * 1024; // lo que se acepta antes de reducir

/** Reduce la foto en el navegador (máx. 1200 px por lado, JPEG ~0.8) para que quepa en el bucket y el PDF no pese de más. */
export async function shrinkPhoto(file: File): Promise<Blob> {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) throw new Error("La foto debe ser JPG, PNG o WebP");
  if (file.size > MAX_SOURCE) throw new Error("La foto pesa demasiado (máximo 25 MB)");
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error("No se pudo leer la imagen");
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("No se pudo procesar la imagen");
  ctx.fillStyle = "#fff"; // JPEG no tiene transparencia: el fondo de un PNG recortado sale blanco, no negro
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.8));
  if (!blob) throw new Error("No se pudo procesar la imagen");
  if (blob.size > MAX_UPLOAD) throw new Error("La foto sigue pesando más de 2 MB; prueba con otra más sencilla");
  return blob;
}

const businessId = () => {
  const id = useErp.getState().profile?.businessId;
  if (!id) throw new Error("No hay un negocio activo");
  return id;
};

const setPhoto = (productId: string, imageUrl: string | undefined) =>
  useErp.setState((s) => ({ products: s.products.map((p) => (p.id === productId ? { ...p, imageUrl } : p)) }));

/** Sube (o reemplaza) la foto del producto en `productos/{negocio}/{producto}.jpg` y la liga con `set_product_photo`. */
export async function uploadProductPhoto(productId: string, file: File): Promise<void> {
  const blob = await shrinkPhoto(file);
  const path = `${businessId()}/${productId}.jpg`;
  const bucket = supabase().storage.from(PHOTOS_BUCKET);
  const up = await bucket.upload(path, blob, { contentType: "image/jpeg", upsert: true });
  if (up.error) throw new Error(up.error.message);
  // `?v=` salta el caché del navegador y de la CDN cuando se reemplaza la foto.
  const url = `${bucket.getPublicUrl(path).data.publicUrl}?v=${Date.now()}`;
  const { error } = await supabase().rpc("set_product_photo", { p_product: productId, p_url: url });
  if (error) {
    if (!useErp.getState().products.find((p) => p.id === productId)?.imageUrl) await bucket.remove([path]).catch(() => {});
    throw new Error(error.message);
  }
  setPhoto(productId, url);
}

/** Quita la foto: primero la desliga del producto (deja de salir en el catálogo) y luego borra el archivo. */
export async function removeProductPhoto(productId: string): Promise<void> {
  const { error } = await supabase().rpc("set_product_photo", { p_product: productId, p_url: null });
  if (error) throw new Error(error.message);
  setPhoto(productId, undefined);
  await supabase().storage.from(PHOTOS_BUCKET).remove([`${businessId()}/${productId}.jpg`]).catch(() => {});
}

/** PDF ya generados del negocio (RLS: solo dueño y encargado). */
export async function loadCatalogs(): Promise<CatalogInfo[]> {
  const { data, error } = await supabase().from("catalogs").select("kind, products, generated_at");
  if (error) throw new Error(error.message);
  return (data ?? []).map((r) => ({ kind: r.kind as CatalogKind, products: r.products as number, generatedAt: r.generated_at as string }));
}

/** Pide el PDF a la función `catalogo-pdf` (regenera si cambió algo) y devuelve una URL firmada de 60 s. */
export async function catalogPdfUrl(kind: CatalogKind): Promise<string> {
  const { data, error } = await supabase().functions.invoke("catalogo-pdf", { body: { kind } });
  if (error) {
    const body = error instanceof FunctionsHttpError ? ((await error.context.json().catch(() => null)) as { error?: string } | null) : null;
    throw new Error(body?.error ?? "No se pudo generar el catálogo, intenta de nuevo");
  }
  // En local la función firma con la dirección interna del contenedor: se usa la del navegador (el token no depende del host).
  const url = new URL((data as { url: string }).url);
  const base = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!);
  url.protocol = base.protocol;
  url.host = base.host;
  return url.toString();
}

/** Enlace público del catálogo (el QR del PDF apunta al mismo). */
export const catalogLink = (token: string, kind: CatalogKind) =>
  `${window.location.origin}/c/${token}${kind === "mayoreo" ? "?tipo=mayoreo" : ""}`;

/** Invalida el enlace anterior y devuelve el nuevo token (solo el dueño). */
export async function regenerateCatalogToken(): Promise<string> {
  const { data, error } = await supabase().rpc("regenerate_catalog_token");
  if (error) throw new Error(error.message);
  const token = data as string;
  useErp.setState((s) => ({ business: s.business && { ...s.business, catalogToken: token } }));
  return token;
}
