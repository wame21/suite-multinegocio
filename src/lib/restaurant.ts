import { FunctionsHttpError } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase/client";
import { newId } from "@/lib/utils";
import type { Palette } from "./menu-palette";
import type { ModifierGroup, PickedOption, PricedOption } from "./restaurant-pricing";

export type { ModifierGroup, ModifierOption, PickedOption, PricedOption } from "./restaurant-pricing";

// Capa de datos del restaurante. Contrato de la base en .design/contrato-bd.md.

export type PayMethod = "efectivo" | "tarjeta" | "transferencia";
export type TableOrderStatus = "por_pagar" | "pagado" | "en_preparacion" | "terminado" | "entregado" | "cancelado";

export type TableShape = "cuadrada" | "redonda" | "horizontal" | "vertical";

export interface DiningTable {
  id: string;
  name: string;
  area: string;
  /** Token del QR (`/m/[token]`). Cambia con `regenerateTableQr`. */
  qrToken: string;
  active: boolean;
  sort: number;
  /** Centro de la mesa en el plano de su área (ver components/restaurante/floor.ts); null = sin colocar. */
  x: number | null;
  y: number | null;
  shape: TableShape;
}

/** Motivo que el comensal puede dejar al llamar al mesero; sin motivo la llamada es general. */
export type CallReason = "pedir" | "duda" | "pago";

export interface TableCall {
  id: string;
  tableId: string;
  reason: CallReason | null;
  note: string | null;
  createdAt: string;
  attendedAt: string | null;
}

export interface MenuCategory {
  id: string;
  name: string;
  sort: number;
}

export interface MenuItem {
  id: string;
  categoryId: string;
  name: string;
  description: string;
  price: number;
  photo: string | null;
  available: boolean;
  sort: number;
  modifiers: ModifierGroup[];
}

/** Renglón de un pedido: foto del precio y de las opciones al momento de pedir. */
export interface OrderLine {
  itemId: string;
  name: string;
  qty: number;
  basePrice: number;
  unitPrice: number;
  note: string | null;
  lineTotal: number;
  options: PricedOption[];
}

export interface TableOrder {
  id: string;
  tableId: string;
  folio: string;
  customerName: string;
  items: OrderLine[];
  note: string | null;
  total: number;
  paymentMethod: PayMethod;
  cardAtTable: boolean;
  status: TableOrderStatus;
  trackingToken: string;
  /** Marca de "Ya transferí": caja debe revisar el banco. */
  transferNoticeAt: string | null;
  createdAt: string;
  paidAt: string | null;
  preparingAt: string | null;
  readyAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
}

/** Diseño del menú del comensal: portada y paleta propias; `null` en cada campo = el tema de la app. */
export interface MenuDesign {
  cover: string | null;
  palette: Palette | null;
}

export interface RestaurantSettings {
  /** Un mesero lleva la terminal a la mesa; si está apagado, la tarjeta se paga en caja. */
  cardAtTable: boolean;
  methods: PayMethod[];
  transfer: { bank: string; holder: string; clabe: string };
  folioPrefix: string;
  /** Mensaje de bienvenida del menú público (hasta 200 caracteres). */
  welcome?: string;
  design?: MenuDesign;
}

// ---------------------------------------------------------------------------
// Personal (sesión; lo que cada puesto puede hacer lo decide la base)
// ---------------------------------------------------------------------------
/* eslint-disable @typescript-eslint/no-explicit-any -- filas de Supabase sin tipos generados */
const toTable = (r: any): DiningTable => ({
  id: r.id, name: r.name, area: r.area, qrToken: r.qr_token, active: r.active, sort: r.sort,
  x: r.pos_x ?? null, y: r.pos_y ?? null, shape: r.shape ?? "cuadrada",
});
const toCall = (r: any): TableCall => ({
  id: r.id, tableId: r.table_id, reason: r.reason, note: r.note, createdAt: r.created_at, attendedAt: r.attended_at,
});
const toCategory = (r: any): MenuCategory => ({ id: r.id, name: r.name, sort: r.sort });
const toItem = (r: any): MenuItem => ({
  id: r.id, categoryId: r.category_id, name: r.name, description: r.description, price: Number(r.price),
  photo: r.photo, available: r.available, sort: r.sort, modifiers: r.modifiers,
});
const toOrder = (r: any): TableOrder => ({
  id: r.id, tableId: r.table_id, folio: r.folio, customerName: r.customer_name, items: r.items, note: r.note,
  total: Number(r.total), paymentMethod: r.payment_method, cardAtTable: r.card_at_table, status: r.status,
  trackingToken: r.tracking_token, transferNoticeAt: r.transfer_notice_at, createdAt: r.created_at, paidAt: r.paid_at,
  preparingAt: r.preparing_at, readyAt: r.ready_at, deliveredAt: r.delivered_at, cancelledAt: r.cancelled_at,
});
/* eslint-enable @typescript-eslint/no-explicit-any */

function must<T>(r: { data: T; error: { message: string } | null }): NonNullable<T> {
  if (r.error) throw new Error(r.error.message);
  return r.data as NonNullable<T>;
}

export async function listTables(): Promise<DiningTable[]> {
  return must(await supabase().from("dining_tables").select("*").order("sort").order("name")).map(toTable);
}

export async function listMenu(): Promise<{ categories: MenuCategory[]; items: MenuItem[] }> {
  const sb = supabase();
  const [c, i] = await Promise.all([
    sb.from("menu_categories").select("*").order("sort").order("name"),
    sb.from("menu_items").select("*").order("sort").order("name"),
  ]);
  return { categories: must(c).map(toCategory), items: must(i).map(toItem) };
}

/**
 * Pedidos creados desde `since` (ISO; sin él, las últimas 24 horas) más los que sigan abiertos, sean de cuando sean:
 * un pedido olvidado sigue contando para el tope por mesa y debe verse para poder cerrarlo. Más recientes primero.
 */
export async function listTableOrders(since = new Date(Date.now() - 864e5).toISOString()): Promise<TableOrder[]> {
  // Estados abiertos = OPEN de components/restaurante/orders.ts (lib no importa de components). Comillas: el ISO lleva ":" y ".".
  const filter = `created_at.gte."${since}",status.in.(por_pagar,pagado,en_preparacion,terminado)`;
  return must(await supabase().from("table_orders").select("*").or(filter).order("created_at", { ascending: false })).map(toOrder);
}

export async function getRestaurantSettings(): Promise<RestaurantSettings> {
  return must(await supabase().from("settings").select("value").eq("key", "restaurant").single()).value;
}

/** Cambia el estado de un pedido; la base valida puesto y transición (ver contrato). */
export async function setTableOrderStatus(id: string, status: TableOrderStatus): Promise<TableOrder> {
  return toOrder(must(await supabase().rpc("set_table_order_status", { p_id: id, p_status: status })));
}

/** Llamadas al mesero que siguen abiertas, la más antigua primero (RLS: dueño y mesero de su negocio). */
export async function listOpenCalls(): Promise<TableCall[]> {
  return must(await supabase().from("table_calls").select("*").is("attended_at", null).order("created_at")).map(toCall);
}

/** Llamadas en vivo (INSERT y UPDATE). Devuelve la función para cancelar la suscripción. */
export function subscribeTableCalls(businessId: string, onChange: (call: TableCall) => void, onJoin: () => void): () => void {
  const sb = supabase();
  const channel = sb
    .channel(`table_calls:${newId()}`)
    .on("postgres_changes", { event: "*", schema: "public", table: "table_calls", filter: `business_id=eq.${businessId}` }, (p) => {
      if (p.eventType !== "DELETE") onChange(toCall(p.new));
    })
    // En cada unión, también al reconectar: Realtime no reenvía lo que pasó con el canal caído.
    .subscribe((status) => status === "SUBSCRIBED" && onJoin());
  return () => void sb.removeChannel(channel);
}

/** El mesero (o el dueño) llegó a la mesa. Si otro ya la atendió, devuelve la llamada como quedó. */
export async function attendTableCall(id: string): Promise<TableCall> {
  return toCall(must(await supabase().rpc("attend_table_call", { p_id: id })));
}

/** Pedidos en vivo (INSERT y UPDATE). Devuelve la función para cancelar la suscripción. */
export function subscribeTableOrders(businessId: string, onChange: (order: TableOrder) => void, onJoin: () => void): () => void {
  const sb = supabase();
  const channel = sb
    .channel(`table_orders:${newId()}`)
    // Con filtro, Realtime descarta los canales de otros negocios antes de correr la RLS por cada uno.
    .on("postgres_changes", { event: "*", schema: "public", table: "table_orders", filter: `business_id=eq.${businessId}` }, (p) => {
      if (p.eventType !== "DELETE") onChange(toOrder(p.new));
    })
    // En cada unión, también al reconectar: Realtime no reenvía lo que pasó con el canal caído.
    .subscribe((status) => status === "SUBSCRIBED" && onJoin());
  return () => void sb.removeChannel(channel);
}

// Solo dueño ---------------------------------------------------------------
export async function saveTable(
  t: Pick<DiningTable, "name" | "area" | "active" | "sort"> & Partial<Pick<DiningTable, "x" | "y" | "shape">> & { id?: string },
): Promise<DiningTable> {
  // Solo las columnas editables: quien pasa la mesa completa ({ ...t }) trae qrToken y PostgREST lo rechaza.
  // x, y y shape van solo si se dan (undefined no viaja en el JSON).
  const { id, name, area, active, sort, x, y, shape } = t;
  const fields = { name, area, active, sort, pos_x: x, pos_y: y, shape };
  const q = id ? supabase().from("dining_tables").update(fields).eq("id", id) : supabase().from("dining_tables").insert(fields);
  const r = await q.select().single();
  if (r.error?.code === "23505") throw new Error("Ya existe una mesa con ese nombre");
  return toTable(must(r));
}

/** Borra la mesa (RLS: solo el dueño de un restaurante). Con pedidos la FK lo impide: ahí se desactiva. */
export async function deleteTable(id: string): Promise<void> {
  const { error } = await supabase().from("dining_tables").delete().eq("id", id);
  if (error?.code === "23503") throw new Error("Esta mesa ya tiene pedidos: desactívala en lugar de borrarla");
  if (error) throw new Error(error.message);
}

/** Mueve la mesa en el plano (y, si se da, le cambia la forma) sin tocar lo demás. */
export async function placeTableOnMap(id: string, place: { x: number; y: number; shape?: TableShape }): Promise<DiningTable> {
  const fields = { pos_x: Math.round(place.x), pos_y: Math.round(place.y), shape: place.shape };
  return toTable(must(await supabase().from("dining_tables").update(fields).eq("id", id).select().single()));
}

/** Invalida el QR impreso anterior. */
export async function regenerateTableQr(id: string): Promise<DiningTable> {
  return toTable(must(await supabase().rpc("regenerate_table_qr", { p_id: id })));
}

export async function saveCategory(c: Pick<MenuCategory, "name" | "sort"> & { id?: string }): Promise<MenuCategory> {
  const { id, ...fields } = c;
  const q = id ? supabase().from("menu_categories").update(fields).eq("id", id) : supabase().from("menu_categories").insert(fields);
  return toCategory(must(await q.select().single()));
}

/** Guarda el orden de categorías o de platillos (ids en el orden nuevo); la base rechaza ids de otro negocio. */
export async function setMenuOrder(kind: "categorias" | "platillos", ids: string[]): Promise<void> {
  must(await supabase().rpc("set_menu_order", { p_kind: kind, p_ids: ids }));
}

/** Guarda el platillo y, si se da, su costo (que solo ve el dueño). */
export async function saveMenuItem(item: Omit<MenuItem, "id"> & { id?: string }, cost?: number): Promise<MenuItem> {
  const sb = supabase();
  const { id, categoryId, ...rest } = item;
  const fields = { ...rest, category_id: categoryId };
  const row = must(await (id ? sb.from("menu_items").update(fields).eq("id", id) : sb.from("menu_items").insert(fields)).select().single());
  if (cost !== undefined) must(await sb.from("menu_item_costs").upsert({ item_id: row.id, cost }).select());
  return toItem(row);
}

export async function getMenuItemCosts(): Promise<Record<string, number>> {
  const rows = must(await supabase().from("menu_item_costs").select("item_id, cost"));
  return Object.fromEntries(rows.map((r: { item_id: string; cost: number }) => [r.item_id, Number(r.cost)]));
}

export async function saveRestaurantSettings(value: RestaurantSettings): Promise<void> {
  must(await supabase().from("settings").update({ value }).eq("key", "restaurant").select());
}

// ---------------------------------------------------------------------------
// Comensal (anónimo; solo lectura de su mesa y su pedido)
// ---------------------------------------------------------------------------
export interface TableMenu {
  business: { name: string; logoUrl: string | null; accentColor: string | null; welcome: string | null };
  table: { name: string; area: string };
  cardAtTable: boolean;
  methods: PayMethod[];
  design: MenuDesign;
  categories: { id: string; name: string; items: Omit<MenuItem, "categoryId" | "available" | "sort">[] }[];
}

export interface PlacedOrder {
  trackingToken: string;
  folio: string;
  status: TableOrderStatus;
  total: number;
  paymentMethod: PayMethod;
  cardAtTable: boolean;
}

export interface PublicOrderStatus {
  folio: string;
  status: TableOrderStatus;
  customerName: string;
  items: OrderLine[];
  note: string | null;
  total: number;
  paymentMethod: PayMethod;
  cardAtTable: boolean;
  transferNotified: boolean;
  table: string;
  business: string;
  logoUrl: string | null;
  design: MenuDesign;
  /** Solo en pedidos por transferencia. */
  transfer: RestaurantSettings["transfer"] | null;
  createdAt: string;
  paidAt: string | null;
  preparingAt: string | null;
  readyAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
}

export interface PublicTableCall {
  createdAt: string;
  reason: CallReason | null;
  note: string | null;
}

/** Llamada abierta de la mesa del QR; `null` si no hay. Se consulta cada pocos segundos mientras espera. */
export async function fetchTableCall(token: string): Promise<PublicTableCall | null> {
  return must(await supabase().rpc("table_call", { p_token: token }));
}

/**
 * Llama al mesero desde la mesa. Sin motivo es una llamada general; la nota se corta a 100 caracteres.
 * Lanza un Error con el mensaje en español de la base (mesa no disponible, espera unos segundos…).
 */
export async function callWaiter(token: string, reason: CallReason | null, note: string): Promise<PublicTableCall> {
  return must(await supabase().rpc("call_waiter", { p_token: token, p_reason: reason, p_note: note }));
}

/** Menú de la mesa del QR; `null` si el QR no es válido, la mesa está inactiva o el restaurante no opera. */
export async function fetchTableMenu(token: string): Promise<TableMenu | null> {
  return must(await supabase().rpc("table_menu", { p_token: token }));
}

/** Carta pública (`/carta/[token]`): el menú del restaurante sin mesa, solo para ver. */
export type CartaMenu = Pick<TableMenu, "business" | "categories" | "design">;

/** Carta por el token del negocio; `null` si el token no existe, es de una boutique o el restaurante no opera. */
export async function fetchCarta(token: string): Promise<CartaMenu | null> {
  return must(await supabase().rpc("public_menu", { p_token: token }));
}

/** Estado de un pedido por su token de seguimiento; `null` si no existe. Se consulta cada 5 s. */
export async function fetchOrderStatus(tracking: string): Promise<PublicOrderStatus | null> {
  return must(await supabase().rpc("table_order_status", { p_tracking: tracking }));
}

/** "Ya transferí": avisa a caja que revise el banco. No se sube comprobante. */
export async function notifyTransfer(tracking: string): Promise<void> {
  must(await supabase().rpc("table_order_transfer_notice", { p_tracking: tracking }));
}

/**
 * Crea el pedido por la Edge Function `table-order` (límite por IP). El servidor recalcula precios y
 * modificadores; `items` solo dice qué platillos, cuántos, su nota y qué opciones.
 * Lanza un Error con el mensaje en español de la base (mesa inactiva, opción agotada, demasiados intentos…).
 */
export async function placeTableOrder(input: {
  token: string;
  name: string;
  items: { itemId: string; qty: number; note?: string; options?: PickedOption[] }[];
  note?: string;
  method: PayMethod;
}): Promise<PlacedOrder> {
  const { data, error } = await supabase().functions.invoke<PlacedOrder>("table-order", { body: input });
  if (error) {
    const body = error instanceof FunctionsHttpError ? await error.context.json().catch(() => null) : null;
    throw new Error(body?.error ?? "No se pudo crear el pedido, intenta de nuevo");
  }
  return data!;
}
