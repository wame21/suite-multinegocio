import { FunctionsHttpError } from "@supabase/supabase-js";
import { onlyDigits } from "@/lib/clabe";
import { mxn } from "@/lib/format";
import { supabase } from "@/lib/supabase/client";
import { newId } from "@/lib/utils";

export type CatalogKind = "menudeo" | "mayoreo";
export type RequestStatus = "pendiente" | "aceptada" | "convertida" | "rechazada";

function must<T>(r: { data: T; error: { message: string } | null }): NonNullable<T> {
  if (r.error) throw new Error(r.error.message);
  return r.data as NonNullable<T>;
}

// ---------------------------------------------------------------------------
// Catálogo público (anónimo)
// ---------------------------------------------------------------------------
export interface CatalogTier { id: string; name: string; minPieces: number; description: string }
export interface CatalogVariant { variantKey: string; color: string; hex: string | null; size: string }
export interface CatalogItem {
  id: string;
  sku: string;
  name: string;
  brand: string;
  category: string;
  imageUrl: string | null;
  price: number;
  /** Solo en mayoreo: precio por id de nivel. */
  prices: Record<string, number> | null;
  variants: CatalogVariant[];
}
export interface PublicCatalog {
  kind: CatalogKind;
  business: { name: string; logoUrl: string | null; accentColor: string | null; whatsapp: string | null };
  tiers: CatalogTier[] | null;
  items: CatalogItem[];
}

/** Catálogo del enlace; `null` si el enlace no es válido, el negocio no está activo o el mayoreo está apagado. */
export async function fetchPublicCatalog(token: string, kind: CatalogKind): Promise<PublicCatalog | null> {
  const { data, error } = await supabase().rpc("public_catalog", { p_token: token, p_kind: kind });
  if (error?.code === "PT404") return null;
  return must({ data, error }) as PublicCatalog;
}

export interface RequestStatusItem { name: string | null; color: string; size: string; qty: number; unitPrice: number; available: boolean | null }
export interface PublicRequestStatus {
  status: RequestStatus;
  kind: CatalogKind;
  customerName: string;
  pieces: number;
  subtotal: number;
  createdAt: string;
  rejectReason: string | null;
  items: RequestStatusItem[];
  quote: { folio: string; total: number } | null;
  business: { name: string; whatsapp: string | null };
}

/** Estado de una solicitud por su token de seguimiento; `null` si no existe. */
export async function fetchRequestStatus(tracking: string): Promise<PublicRequestStatus | null> {
  const { data, error } = await supabase().rpc("catalog_request_status", { p_tracking: tracking });
  if (error) throw new Error(error.message);
  return (data as PublicRequestStatus | null) ?? null;
}

export interface SubmitInput {
  captcha: string;
  token: string;
  kind: CatalogKind;
  name: string;
  phone: string;
  city: string;
  note: string;
  items: { variantKey: string; qty: number }[];
}

/** Envía la solicitud por la Edge Function (captcha y límites en el servidor). Lanza un Error con el mensaje en español. */
export async function submitCatalogRequest(input: SubmitInput): Promise<{ trackingToken: string }> {
  const { data, error } = await supabase().functions.invoke<{ trackingToken: string }>("catalogo-solicitud", { body: input });
  if (error) {
    const body = error instanceof FunctionsHttpError ? await error.context.json().catch(() => null) : null;
    throw new Error(body?.error ?? "No se pudo enviar la solicitud, intenta de nuevo");
  }
  return data!;
}

/** Nivel que corresponde a `pieces` (el de mayor mínimo alcanzado) y subtotal estimado; la tienda confirma el precio final. */
export function estimate(lines: { item: CatalogItem; qty: number }[], tiers: CatalogTier[] | null) {
  const pieces = lines.reduce((a, l) => a + l.qty, 0);
  const tier = tiers?.filter((t) => t.minPieces <= pieces).sort((a, b) => b.minPieces - a.minPieces)[0];
  const unitPrice = (item: CatalogItem) => (tier && item.prices?.[tier.id]) ?? item.price;
  return { pieces, tier, unitPrice, subtotal: lines.reduce((a, l) => a + l.qty * unitPrice(l.item), 0) };
}

/** Enlace de WhatsApp (México) con texto prellenado; sin teléfono abre el selector de contactos. */
export const waLink = (phone: string | null | undefined, text: string) =>
  `https://wa.me/${phone ? `52${onlyDigits(phone).slice(-10)}` : ""}?text=${encodeURIComponent(text)}`;

// ---------------------------------------------------------------------------
// Bandeja (dueño y encargado)
// ---------------------------------------------------------------------------
export interface RequestItem { productId: string; variantKey: string; qty: number; unitPrice: number; available: boolean | null }
export interface CatalogRequest {
  id: string;
  kind: CatalogKind;
  trackingToken: string;
  status: RequestStatus;
  customerName: string;
  phone: string;
  city: string;
  note: string | null;
  items: RequestItem[];
  pieces: number;
  subtotal: number;
  tierId: string | null;
  quoteId: string | null;
  rejectReason: string | null;
  createdAt: string;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
const toRequest = (r: any): CatalogRequest => ({
  id: r.id,
  kind: r.kind,
  trackingToken: r.tracking_token,
  status: r.status,
  customerName: r.customer_name,
  phone: r.phone,
  city: r.city,
  note: r.note,
  items: r.items,
  pieces: r.pieces,
  subtotal: Number(r.subtotal),
  tierId: r.tier_id,
  quoteId: r.quote_id,
  rejectReason: r.reject_reason,
  createdAt: r.created_at,
});
/* eslint-enable @typescript-eslint/no-explicit-any */

/** Solicitudes por atender (pendientes y aceptadas), las más recientes primero. RLS limita al negocio. */
export async function listOpenRequests(): Promise<CatalogRequest[]> {
  const rows = must(await supabase().from("catalog_requests").select("*").in("status", ["pendiente", "aceptada"]).order("created_at", { ascending: false }));
  return rows.map(toRequest);
}

export async function getRequest(id: string): Promise<CatalogRequest | null> {
  const row = must(await supabase().from("catalog_requests").select("*").eq("id", id).maybeSingle());
  return row ? toRequest(row) : null;
}

/** Avisa de cualquier cambio en las solicitudes del negocio. Devuelve la función para cancelar. */
export function subscribeRequests(businessId: string, onChange: () => void): () => void {
  const sb = supabase();
  const channel = sb
    .channel(`catalog_requests:${newId()}`)
    .on("postgres_changes", { event: "*", schema: "public", table: "catalog_requests", filter: `business_id=eq.${businessId}` }, onChange)
    .subscribe();
  return () => void sb.removeChannel(channel);
}

export async function acceptRequest(id: string) {
  return toRequest(must(await supabase().rpc("accept_catalog_request", { p_id: id })));
}

export async function rejectRequest(id: string, reason: string) {
  return toRequest(must(await supabase().rpc("reject_catalog_request", { p_id: id, p_reason: reason })));
}

/** Crea la cotización real (gasta un folio). `available` lleva EXACTAMENTE un renglón por variante de la solicitud. */
export async function confirmRequest(id: string, available: { variantKey: string; available: boolean }[]) {
  return toRequest(must(await supabase().rpc("confirm_catalog_request", { p_id: id, p_available: available })));
}

/** Token del enlace público del negocio, para armar el link de seguimiento. */
export async function fetchCatalogToken(businessId: string): Promise<string> {
  return must(await supabase().from("businesses").select("catalog_token").eq("id", businessId).single()).catalog_token;
}

/** Texto de WhatsApp para avisar al cliente según el estado; nada se envía solo. */
export function notifyText(r: CatalogRequest, business: string, link: string, quote?: { folio: string; total: number }) {
  const hi = `Hola ${r.customerName.split(" ")[0]}, te escribimos de ${business}.`;
  switch (r.status) {
    case "pendiente":
      return `${hi} Recibimos tu solicitud de ${r.pieces} piezas y la estamos revisando. Sigue su estado aquí: ${link}`;
    case "aceptada":
      return `${hi} Ya revisamos tu solicitud de ${r.pieces} piezas y estamos confirmando la disponibilidad de cada prenda. Sigue su estado aquí: ${link}`;
    case "convertida":
      return `${hi} Tu cotización${quote ? ` ${quote.folio} por ${mxn(quote.total)}` : ""} ya está lista. Revísala aquí: ${link}`;
    case "rechazada":
      return `${hi} Por ahora no podemos surtir tu solicitud${r.rejectReason ? `: ${r.rejectReason}` : ""}. Detalle aquí: ${link}`;
  }
}
