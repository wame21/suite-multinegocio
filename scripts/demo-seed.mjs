// Datos de demo para grabar el video: una boutique con 2 sucursales, catálogo, inventario, ~3 meses de ventas,
// clientes, cotizaciones de mayoreo y gastos; y un restaurante de la misma dueña con mesas, menú, personal y pedidos. Pasa por las mismas RPC que la app; la llave de servicio solo
// marca la membresía como pagada y mueve fechas al pasado (las RPC sellan todo con now()). Solo corre contra el Supabase LOCAL.
// Uso: pnpm db:demo (una vez; si truena a medias borra lo que creó)
import { createBusiness, newClient, service, user } from "./db-helpers.mjs";

const OWNER = "demo@boutique.test";
const SELLER = "karla@boutique.test";
const DAY = 86_400_000;
const now = Date.now();
const iso = (t) => new Date(t).toISOString();
const must = ({ data, error }) => {
  if (error) throw error;
  return data;
};

// Aleatorio con semilla: cada corrida genera la misma boutique.
let seed = 20261023;
const rand = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const weighted = (pairs) => {
  let r = rand() * pairs.reduce((a, [, w]) => a + w, 0);
  for (const [v, w] of pairs) if ((r -= w) < 0) return v;
  return pairs[0][0];
};

const HEX = {
  Negro: "#111111", Blanco: "#ffffff", Marfil: "#f3ead8", "Rosa palo": "#e8b4b8", Arena: "#d8c3a5",
  "Verde olivo": "#6b7a3a", Terracota: "#c0603f", "Azul marino": "#1f2a44", Rojo: "#b3262e",
  "Azul claro": "#8fb3d9", "Azul oscuro": "#2b3f63", "Azul medio": "#4f6fa0", "Gris jaspe": "#b8b8b8",
  "Champaña": "#e6d3a3", Crema: "#f1e6d2", "Café": "#6f4e37", Camel: "#b5835a", Coral: "#f08a6c", "Azul cielo": "#9cc8e8",
};
const ROPA = ["S", "M", "L", "XL"];
const PANT = ["28", "30", "32", "34", "36"];
const UNI = ["Única"];
// Piezas relativas por talla: base de las compras y de los pedidos de mayoreo.
const CURVE = { S: 2, M: 3, L: 3, XL: 1.5, 28: 1, 30: 2, 32: 2, 34: 1.5, 36: 1, "Única": 3 };

// [sku, nombre, categoría, precio, costo, tallas, colores, qué tanto se vende]
const CATALOG = [
  ["BL-101", "Blusa satinada Lía", "Blusas", 549, 210, ROPA, ["Marfil", "Negro", "Rosa palo"], 3],
  ["BL-102", "Blusa de lino Brisa", "Blusas", 499, 185, ROPA, ["Blanco", "Arena"], 2],
  ["VE-201", "Vestido midi Olivia", "Vestidos", 899, 340, ROPA, ["Verde olivo", "Negro", "Terracota"], 2.5],
  ["VE-202", "Vestido corto Amalia", "Vestidos", 749, 290, ROPA, ["Azul marino", "Rojo"], 2],
  ["JE-301", "Jean mom fit", "Jeans", 699, 260, PANT, ["Azul claro", "Azul oscuro"], 3],
  ["JE-302", "Jean wide leg", "Jeans", 799, 300, PANT, ["Azul medio", "Negro"], 2],
  ["PL-401", "Playera básica de algodón", "Playeras", 249, 85, ROPA, ["Blanco", "Negro", "Gris jaspe"], 4],
  ["FA-501", "Falda plisada Nora", "Faldas", 599, 220, ROPA, ["Champaña", "Negro"], 1.5],
  ["CH-601", "Chamarra de mezclilla", "Chamarras y suéteres", 1199, 480, ROPA, ["Azul medio"], 1],
  ["CH-602", "Suéter tejido Alba", "Chamarras y suéteres", 849, 320, ROPA, ["Crema", "Café"], 1.5],
  ["SH-701", "Short de lino", "Shorts", 449, 160, ROPA, ["Arena", "Blanco"], 1.5],
  ["AC-801", "Bolsa tote de piel", "Accesorios", 1099, 430, UNI, ["Camel", "Negro"], 1],
  ["AC-802", "Pañoleta de seda", "Accesorios", 299, 95, UNI, ["Coral", "Azul cielo"], 1.5],
];

// [nombre, negocio, teléfono, ciudad, estado, tipo, rfc]
const CUSTOMERS = [
  ["Ana Sofía Torres", null, "3310000101", "Guadalajara", "Jalisco", "menudeo"],
  ["Daniela Herrera", null, "3310000102", "Zapopan", "Jalisco", "menudeo"],
  ["Fernanda Ríos", null, "5510000103", "Ciudad de México", "CDMX", "menudeo"],
  ["Valeria Castro", null, "8110000104", "Monterrey", "Nuevo León", "menudeo"],
  ["Lucía Méndez", null, "4420000105", "Querétaro", "Querétaro", "menudeo"],
  ["Paola Jiménez", null, "3310000106", "Tlaquepaque", "Jalisco", "menudeo"],
  ["Regina Ortiz", null, "4770000107", "León", "Guanajuato", "menudeo"],
  ["Camila Navarro", null, "2220000108", "Puebla", "Puebla", "menudeo"],
  ["Rosa Elena Vargas", "Boutique Rosé", "4430000109", "Morelia", "Michoacán", "mayorista", "VARR850312AB1"],
  ["Gabriela Soto", "Moda Gaby", "4490000110", "Aguascalientes", "Aguascalientes", "mayorista", "SOGG900724CD2"],
  ["Héctor Salinas", "Distribuidora Salinas", "6670000111", "Culiacán", "Sinaloa", "distribuidor", "DSA1503109K3"],
];

const WHOLESALE = {
  enabled: true,
  tiers: [
    { id: "lista", name: "Precio de lista", minPieces: 1, discount: 0, description: "Precio de lista" },
    { id: "mayoreo", name: "Mayoreo", minPieces: 12, discount: 0.2, description: "Desde 12 piezas surtidas" },
    { id: "distribuidor", name: "Distribuidor", minPieces: 60, discount: 0.3, description: "Desde 60 piezas surtidas" },
  ],
  distributorCustomerMin: 36,
  depositPct: 0.5,
  freeShippingFrom: 10000,
  flatShipping: 350,
  validityDays: 7,
  packages: [
    {
      id: "basico-24", name: "Paquete Básico 24", pieces: 24, description: "Blusas, playeras y jeans con curva de tallas",
      mix: [{ category: "Blusas", qty: 8 }, { category: "Playeras", qty: 10 }, { category: "Jeans", qty: 6 }],
    },
  ],
  bank: { bank: "BBVA", holder: "Boutique Marea S.A. de C.V.", clabe: "012180001234567899" },
};

// Cotizaciones: [días atrás, cliente, [[sku, veces la curva de tallas]], estado, anticipo (fracción del total) o null]
const QUOTES = [
  [48, "Moda Gaby", [["JE-301", 1], ["VE-202", 1]], "convertida", 1],
  [21, "Boutique Rosé", [["BL-101", 1], ["FA-501", 0.5]], "convertida", 1],
  [2, "Distribuidora Salinas", [["PL-401", 2], ["JE-302", 1]], "enviada", null],
  [0, "Moda Gaby", [["VE-201", 1]], "borrador", null],
];

// ---------------------------------------------------------------------------
// Negocio, membresía, configuración, sucursales y equipo
// ---------------------------------------------------------------------------
const owner = await user(OWNER, { name: "Mariana López", business_name: "Boutique Marea" }).catch((e) => {
  throw new Error(`${e.message}. ¿Ya corriste el demo? Borra antes las cuentas @boutique.test y @terraza.test y sus negocios`);
});
const db = owner.db;
const biz = must(await db.from("businesses").select("*").single());
must(await service.from("businesses").update({ paid_until: iso(now + 30 * DAY) }).eq("id", biz.id));

const setting = async (key, value) =>
  must(await db.from("settings").upsert({ business_id: biz.id, key, value, updated_at: iso(now) }, { onConflict: "business_id,key" }));
await setting("profile", {
  legalName: "Boutique Marea S.A. de C.V.", phone: "3310000000", email: "", instagram: "", web: "",
  city: "Guadalajara, Jalisco", address: "Av. Juárez 120, Centro", ticketFooter: "¡Gracias por tu compra! Cambios en 15 días con ticket.",
  logoUrl: null, accentColor: null,
});
await setting("wholesale", WHOLESALE);

const [principal] = must(await db.from("branches").select("*"));
const matriz = must(await db.from("branches")
  .update({ name: "Matriz Centro", short: "Centro", address: "Av. Juárez 120, Centro, Guadalajara" })
  .eq("id", principal.id).select().single());
const andares = must(await db.from("branches")
  .insert({ name: "Plaza Andares", short: "Andares", address: "Blvd. Puerta de Hierro 4965, Zapopan", pos: true, sort: 1 })
  .select().single());

const seller = await user(SELLER, { name: "Karla Ruiz", invite_code: biz.invite_code });
must(await db.rpc("set_member", { p_id: seller.id, p_role: "vendedor", p_branch: andares.id }));

// ---------------------------------------------------------------------------
// Catálogo e inventario inicial (compra de hace 3 meses)
// ---------------------------------------------------------------------------
const opened = now - 92 * DAY;
const products = [];
for (const [sku, name, category, price, cost, sizes, colors, weight] of CATALOG) {
  const p = must(await db.from("products")
    .insert({ sku, name, brand: "Marea", category, price, sizes, colors: colors.map((c) => ({ name: c, hex: HEX[c] })) })
    .select().single());
  must(await db.from("product_costs").insert({ product_id: p.id, cost }));
  p.weight = weight;
  p.variants = colors.flatMap((c) => sizes.map((s) => ({ key: `${p.id}|${c}|${s}`, color: c, size: s })));
  products.push(p);
}
const bySku = Object.fromEntries(products.map((p) => [p.sku, p]));

// Copia local de la existencia para no vender lo que no hay.
const stock = { [matriz.id]: {}, [andares.id]: {} };
for (const [branch, factor] of [[matriz, 5], [andares, 3]]) {
  const entries = products.flatMap((p) => p.variants.map((v) => {
    // Unas cuantas variantes llegan cortas para que el inventario muestre alertas de mínimo.
    const qty = rand() < 0.06 ? 1 : Math.max(1, Math.round(CURVE[v.size] * factor * (0.8 + rand() * 0.5)));
    stock[branch.id][v.key] = qty;
    return { variantKey: v.key, qty };
  }));
  must(await db.rpc("move_stock", { p_entries: entries, p_branch: branch.id, p_type: "entrada", p_ref: "OC-0001", p_note: "Compra inicial de temporada" }));
}
must(await service.from("movements").update({ date: iso(opened) }).eq("business_id", biz.id).eq("type", "entrada"));
must(await service.from("products").update({ created_at: iso(opened) }).eq("business_id", biz.id));

const customers = must(await db.from("customers").insert(CUSTOMERS.map(([name, business, phone, city, state, type, rfc], i) => ({
  name, business, phone, city, state, type, rfc: rfc ?? null, since: iso(opened + i * 6 * DAY),
}))).select());
const retail = customers.filter((c) => c.type === "menudeo");
const byLabel = Object.fromEntries(customers.map((c) => [c.business ?? c.name, c]));

// ---------------------------------------------------------------------------
// Ventas de los últimos 90 días (más movimiento conforme se acerca hoy) y cotizaciones de mayoreo
// ---------------------------------------------------------------------------
const lineFor = (p, v, qty) => ({
  productId: p.id, variantKey: v.key, name: p.name, color: v.color, size: v.size, qty, unitPrice: p.price, unitCost: 0, listPrice: p.price,
});
const status = (order, s, shipping) => db.rpc("set_order_status", { p_order: order.id, p_status: s, p_shipping: shipping ?? null });
const tracking = () => String(Math.floor(rand() * 1e12)).padStart(12, "0");
const backdate = async (order, t) => {
  must(await service.from("orders").update({ date: iso(t), payments: order.payments.map((x) => ({ ...x, date: iso(t) })) }).eq("id", order.id));
  must(await service.from("movements").update({ date: iso(t) }).eq("business_id", biz.id).eq("ref", order.folio));
};

async function sale(t) {
  const channel = weighted([["tienda", 50], ["instagram", 18], ["whatsapp", 17], ["web", 15]]);
  const online = channel !== "tienda";
  const branch = !online && rand() < 0.45 ? andares : matriz;
  const items = [];
  for (let n = 1 + (rand() < 0.35) + (rand() < 0.12); n > 0; n--) {
    const p = weighted(products.map((x) => [x, x.weight]));
    const free = p.variants.filter((v) => stock[branch.id][v.key] > 0 && !items.some((it) => it.variantKey === v.key));
    if (!free.length) continue;
    const v = pick(free);
    const qty = stock[branch.id][v.key] > 1 && rand() < 0.15 ? 2 : 1;
    stock[branch.id][v.key] -= qty;
    items.push(lineFor(p, v, qty));
  }
  if (!items.length) return;

  const subtotal = items.reduce((a, it) => a + it.qty * it.unitPrice, 0);
  const discount = !online && rand() < 0.1 ? Math.round(subtotal * 0.1) : 0;
  const pickup = online && rand() < 0.15;
  const shipping = online && !pickup && subtotal < 1500 ? 129 : 0;
  const total = subtotal - discount + shipping;
  const customer = online || rand() < 0.3 ? pick(retail) : null;
  const method = !online
    ? weighted([["efectivo", 45], ["tarjeta", 45], ["transferencia", 10]])
    : weighted(channel === "web" ? [["mercadopago", 60], ["paypal", 15], ["tarjeta", 25]] : [["transferencia", 70], ["mercadopago", 30]]);
  const age = (now - t) / DAY;
  // En línea, lo de los últimos 2 días sigue pendiente o apartado; lo demás ya se pagó y salió.
  const half = Math.round(total / 2);
  const paid = !online ? total : age < 2 ? pick([0, half, total]) : age < 15 && rand() < 0.05 ? half : total;
  const cancel = online && age > 7 && rand() < 0.04;

  let order = must(await db.rpc("create_order", { p: {
    channel, customerId: customer?.id, customerName: customer?.name ?? "Público general", branch: branch.id, items, discount, shipping,
    payments: paid && !cancel ? [{ amount: paid, method }] : [], status: online ? undefined : "entregado", pickup,
    shippingInfo: online && !pickup ? { city: `${customer.city}, ${customer.state}` } : undefined,
    seller: branch === andares ? "Karla Ruiz" : "Mariana López",
  } }));
  if (cancel) {
    order = must(await status(order, "cancelado"));
    for (const it of items) stock[branch.id][it.variantKey] += it.qty;
  } else if (online && paid === total && age >= 2) {
    if (!pickup) order = must(await status(order, "enviado", { carrier: pick(["Estafeta", "FedEx", "DHL", "J&T"]), tracking: tracking() }));
    if (pickup || age >= 5) order = must(await status(order, "entregado"));
  }
  await backdate(order, t);
}

// Mismas reglas que /mayoreo/nueva: nivel por piezas (o cliente distribuidor), precio redondeado a $5 y envío por monto.
async function quote(t, label, picks, state, depositFrac) {
  const customer = byLabel[label];
  const items = picks.flatMap(([sku, factor]) => bySku[sku].variants
    .map((v) => lineFor(bySku[sku], v, Math.min(stock[matriz.id][v.key], Math.round(CURVE[v.size] * factor))))
    .filter((it) => it.qty > 0));
  const pieces = items.reduce((a, it) => a + it.qty, 0);
  const tier = customer.type === "distribuidor" && pieces >= WHOLESALE.distributorCustomerMin
    ? WHOLESALE.tiers.at(-1)
    : WHOLESALE.tiers.findLast((x) => pieces >= x.minPieces);
  for (const it of items) it.unitPrice = tier.discount ? Math.round((it.listPrice * (1 - tier.discount)) / 5) * 5 : it.listPrice;
  const subtotalList = items.reduce((a, it) => a + it.qty * it.listPrice, 0);
  const subtotal = items.reduce((a, it) => a + it.qty * it.unitPrice, 0);
  const shipping = subtotal >= WHOLESALE.freeShippingFrom ? 0 : WHOLESALE.flatShipping;
  const total = subtotal + shipping;

  const q = must(await db.rpc("save_quote", { p: {
    validUntil: iso(t + WHOLESALE.validityDays * DAY), customerId: customer.id, customerName: label, items, tierId: tier.id,
    subtotalList, discount: subtotalList - subtotal, subtotal, shipping, total, depositPct: WHOLESALE.depositPct,
    status: state === "borrador" ? "borrador" : "enviada",
  } }));
  // save_quote solo guarda borrador o enviada; aceptada/rechazada pasan por set_quote_status como en la app.
  const target = state === "convertida" ? "aceptada" : state;
  if (target !== "borrador" && target !== "enviada") must(await db.rpc("set_quote_status", { p_id: q.id, p_status: target }));
  must(await service.from("quotes").update({ date: iso(t) }).eq("id", q.id));
  if (state !== "convertida") return;

  for (const it of items) stock[matriz.id][it.variantKey] -= it.qty;
  const deposit = { amount: Math.round(total * depositFrac), method: "transferencia", note: depositFrac === 1 ? "Pago total" : "Anticipo" };
  let order = must(await db.rpc("convert_quote", { p_quote: q.id, p_deposit: deposit }));
  if (depositFrac === 1) {
    order = must(await status(order, "enviado", { carrier: "Paquetexpress", tracking: tracking() }));
    order = must(await status(order, "entregado"));
  }
  await backdate(order, t);
}

// Eventos en orden cronológico para que los folios crezcan con la fecha.
const events = QUOTES.map(([days, ...args]) => ({ t: now - days * DAY - 3 * 3_600_000, run: (t) => quote(t, ...args) }));
for (let i = 0; i < 320; i++) {
  let d;
  do d = rand() * 90;
  while (rand() > 1 - d / 150);
  const t = new Date(now - Math.floor(d) * DAY);
  t.setHours(10 + Math.floor(rand() * 10), Math.floor(rand() * 60), 0, 0);
  events.push({ t: Math.min(+t, now - 60_000 - Math.floor(rand() * 7_200_000)), run: sale });
}
events.sort((a, b) => a.t - b.t);
for (const e of events) await e.run(e.t);

// ---------------------------------------------------------------------------
// Gastos fijos de los últimos 3 meses
// ---------------------------------------------------------------------------
const expenses = [];
const today = new Date(now);
for (let m = 2; m >= 0; m--) {
  const at = (day) => new Date(today.getFullYear(), today.getMonth() - m, day, 11).getTime();
  const add = (day, category, description, amount, branch, method = "transferencia") => {
    if (at(day) <= now) expenses.push({ date: iso(at(day)), category, description, amount, branch: branch?.id ?? null, method });
  };
  add(1, "renta", "Renta local Centro", 9500, matriz);
  add(1, "renta", "Renta local Plaza Andares", 14000, andares);
  add(3, "software", "Suscripción del sistema", 499, null, "tarjeta");
  add(5, "publicidad", "Anuncios en Instagram y Facebook", 3000 + Math.round(rand() * 1500), null, "tarjeta");
  add(10, "servicios", "Luz, agua e internet", 1400 + Math.round(rand() * 400));
  add(12, "empaque", "Bolsas, papel de china y cajas", 900, null, "efectivo");
  add(15, "nomina", "Nómina 1.ª quincena", 8000);
  add(20, "envios", "Guías de paquetería", 1500 + Math.round(rand() * 800), null, "tarjeta");
  add(28, "nomina", "Nómina 2.ª quincena", 8000);
}
must(await db.from("expenses").insert(expenses));

const count = async (table) => (await db.from(table).select("*", { count: "exact", head: true })).count;
const boutiqueSummary = `Boutique Marea lista: ${await count("orders")} pedidos, ${await count("quotes")} cotizaciones, ${products.length} productos, ${customers.length} clientes, ${expenses.length} gastos.`;

// ===========================================================================
// Restaurante de la misma dueña: mesas con QR, menú con modificadores, personal y ~2.5 meses de pedidos desde la mesa.
// Los pedidos entran por place_table_order (la RPC de la Edge Function table-order) y avanzan con set_table_order_status
// desde la cuenta del puesto que toca; la llave de servicio solo mueve las fechas al pasado.
// ===========================================================================
// Horas en reloj de Ciudad de México (UTC-6, sin horario de verano), la zona fija de los reportes, sea cual sea la del equipo.
const MX = 6 * 3_600_000;
const mxNow = new Date(now - MX);
const mxAt = (daysAgo, h, m) => Date.UTC(mxNow.getUTCFullYear(), mxNow.getUTCMonth(), mxNow.getUTCDate() - daysAgo, h, m) + MX;
const MIN = 60_000;

const opt = (id, nombre, precio_extra = 0) => ({ id, nombre, precio_extra, disponible: true });
const group = (id, nombre, obligatorio, max, opciones) => ({ id, nombre, obligatorio, min: obligatorio ? 1 : 0, max, opciones });
const TAMANO = group("tamano", "Tamaño", true, 1, [opt("chico", "Chico (12 oz)"), opt("grande", "Grande (16 oz)", 10)]);
const LECHE = group("leche", "Leche", false, 1, [opt("entera", "Entera"), opt("deslactosada", "Deslactosada"), opt("almendra", "Almendra", 12), opt("avena", "Avena", 12)]);
const PROTEINA = group("proteina", "Proteína", false, 1, [opt("pollo", "Pollo", 30), opt("camaron", "Camarón", 45)]);
// [categoría, [[nombre, descripción, precio, costo, modificadores, peso en mañana/comida/noche, disponible]]]
const MENU = [
  ["Café", [
    ["Americano", "Café de Veracruz, tostado medio", 45, 9, [TAMANO, LECHE], [5, 2, 2]],
    ["Capuchino", "Espresso doble con leche espumada", 58, 13, [TAMANO, LECHE], [5, 2, 2]],
    ["Latte de vainilla", "Espresso, leche vaporizada y jarabe de vainilla", 64, 15, [TAMANO, LECHE], [4, 2, 2]],
    ["Espresso doble", "", 40, 7, [], [2, 1, 1]],
    ["Chocolate caliente", "Chocolate de Oaxaca con leche", 55, 14, [TAMANO, LECHE], [1, 0.5, 1.5]],
  ]],
  ["Bebidas frías", [
    ["Frappé de moka", "Con crema batida", 72, 18, [TAMANO, LECHE], [1, 3, 2]],
    ["Limonada", "Recién hecha", 42, 8, [
      group("agua", "Agua", true, 1, [opt("natural", "Natural"), opt("mineral", "Mineral", 5)]),
      group("sabor", "Sabor", false, 1, [opt("pepino", "Pepino con chía"), opt("fresa", "Fresa", 8)]),
    ], [1, 4, 2]],
    ["Jugo de naranja", "Recién exprimido", 48, 14, [TAMANO], [4, 1, 0.3]],
    ["Agua de jamaica", "Vaso de 500 ml", 35, 6, [], [0.5, 3, 1.5]],
  ]],
  ["Desayunos", [
    ["Chilaquiles", "Con crema, queso fresco y cebolla morada", 115, 32, [
      group("salsa", "Salsa", true, 1, [opt("verde", "Verde"), opt("roja", "Roja"), opt("divorciados", "Divorciados")]),
      group("proteina", "Proteína", false, 1, [opt("pollo", "Pollo", 25), opt("huevo", "Huevo estrellado", 15), opt("arrachera", "Arrachera", 45)]),
    ], [5, 1, 0]],
    ["Huevos al gusto", "Con frijoles refritos y tortillas", 95, 24, [
      group("estilo", "Estilo", true, 1, [opt("estrellados", "Estrellados"), opt("revueltos", "Revueltos"), opt("mexicana", "A la mexicana"), opt("rancheros", "Rancheros", 10)]),
    ], [4, 0.5, 0]],
    ["Molletes", "Con frijoles, gratinados, y pico de gallo", 85, 20, [
      group("extras", "Extras", false, 2, [opt("chorizo", "Chorizo", 20), opt("tocino", "Tocino", 20)]),
    ], [3, 0.5, 0.3]],
    ["Hot cakes", "Tres piezas con mantequilla y miel de maple", 89, 18, [
      group("toppings", "Toppings", false, 2, [opt("frutos", "Frutos rojos", 18), opt("nutella", "Nutella", 22), opt("tocino", "Tocino", 20)]),
    ], [3, 0.5, 0.5]],
    ["Enfrijoladas", "Rellenas de pollo, con crema y queso", 98, 25, [], [2, 1, 0]],
  ]],
  ["Platos fuertes", [
    ["Hamburguesa de la casa", "Res de 180 g, queso cheddar y papas a la francesa", 165, 52, [
      group("termino", "Término", true, 1, [opt("medio", "Medio"), opt("tres-cuartos", "Tres cuartos"), opt("bien", "Bien cocido")]),
      group("extras", "Extras", false, 2, [opt("queso", "Queso extra", 15), opt("tocino", "Tocino", 20), opt("aguacate", "Aguacate", 18)]),
    ], [0.3, 4, 4]],
    ["Tacos de arrachera", "Tres tacos con guacamole y cebollitas", 145, 48, [
      group("tortilla", "Tortilla", true, 1, [opt("maiz", "Maíz"), opt("harina", "Harina")]),
    ], [0.2, 4, 3.5]],
    ["Ensalada César", "Lechuga orejona, parmesano y crutones", 120, 30, [PROTEINA], [0.5, 3, 2]],
    ["Pasta Alfredo", "Fettuccine en salsa de queso parmesano", 135, 34, [PROTEINA], [0, 3, 3]],
    ["Club sándwich", "Pavo, tocino, jitomate y papas", 125, 36, [], [0.5, 2.5, 2]],
  ]],
  ["Postres", [
    ["Pay de queso", "Rebanada con mermelada de zarzamora", 65, 16, [], [0.5, 1.5, 3]],
    ["Brownie con helado", "Tibio, con helado de vainilla", 75, 20, [], [0.3, 1.5, 3]],
    ["Flan napolitano", "", 55, 12, [], [0.3, 1, 2]],
    ["Pastel de temporada", "Pregunta por el sabor del día", 70, 20, [], [0, 0, 0], false],
  ]],
];
// [nombre, área, activa]
const TABLES = [
  ...[1, 2, 3, 4, 5, 6].map((n) => [`Mesa ${n}`, "Salón", true]),
  ...[7, 8, 9, 10].map((n) => [`Mesa ${n}`, "Terraza", true]),
  ["Mesa 11", "Terraza", false],
  ["Barra 1", "Barra", true],
  ["Barra 2", "Barra", true],
];
const RESTO_STAFF = [
  ["luis@terraza.test", "Luis Hernández", "mesero"],
  ["sofia@terraza.test", "Sofía Ramírez", "cajero"],
  ["jorge@terraza.test", "Jorge Medina", "cocina"],
];
const DINERS = ["Ana", "Carlos", "Fer", "Diego", "Mariana", "Pablo", "Sofía", "Andrés", "Lupita", "Iván", "Renata", "Toño",
  "Valeria", "Emilio", "Camila", "Rodrigo", "Ximena", "Beto", "Paty", "Héctor"];

// Negocio, perfil y configuración de cobro (create_business ya sembró la configuración base del restaurante).
const restoId = await createBusiness(db, "Terraza Marea", "restaurante");
must(await service.from("businesses").update({ paid_until: iso(now + 30 * DAY) }).eq("id", restoId));
must(await db.from("settings").upsert({ business_id: restoId, key: "profile", updated_at: iso(now), value: {
  legalName: "Terraza Marea S.A. de C.V.", phone: "3310000200", email: "", instagram: "", web: "",
  city: "Guadalajara, Jalisco", address: "Av. Chapultepec 215, Americana", ticketFooter: "¡Gracias por tu visita!",
  logoUrl: null, accentColor: null,
} }, { onConflict: "business_id,key" }));
must(await db.from("settings").update({ value: {
  cardAtTable: true,
  methods: ["efectivo", "tarjeta", "transferencia"],
  transfer: { bank: "BBVA", holder: "Terraza Marea S.A. de C.V.", clabe: "012320001234567895" },
  folioPrefix: "T",
  welcome: "¡Bienvenido a Terraza Marea! Pide desde tu mesa y te avisamos cuando esté listo.",
} }).eq("business_id", restoId).eq("key", "restaurant").select());

const tables = must(await db.from("dining_tables")
  .insert(TABLES.map(([name, area, active], i) => ({ name, area, active, sort: i + 1 }))).select());
const openTables = tables.filter((t) => t.active);
must(await service.from("dining_tables").update({ created_at: iso(now - 80 * DAY) }).eq("business_id", restoId));

const menu = [];
for (const [ci, [category, items]] of MENU.entries()) {
  const cat = must(await db.from("menu_categories").insert({ name: category, sort: ci }).select().single());
  for (const [ii, [name, description, price, cost, modifiers, weights, available = true]] of items.entries()) {
    const it = must(await db.from("menu_items")
      .insert({ category_id: cat.id, name, description, price, available, sort: ii, modifiers }).select().single());
    must(await db.from("menu_item_costs").insert({ item_id: it.id, cost }));
    if (available) menu.push({ ...it, weights });
  }
}

const restoInvite = must(await db.from("businesses").select("invite_code").eq("id", restoId).single()).invite_code;
const staff = {};
for (const [email, name, role] of RESTO_STAFF) {
  const u = await user(email, { name, invite_code: restoInvite });
  must(await db.rpc("set_member", { p_id: u.id, p_role: role, p_branch: null }));
  staff[role] = u.db;
}

// Un pedido como lo haría el comensal: platillos según la hora, con opciones válidas para cada grupo.
let orderNo = 0;
const anonDiner = newClient();
const linesFor = (slot) => Array.from({ length: weighted([[1, 30], [2, 35], [3, 22], [4, 13]]) }, () => {
  const item = weighted(menu.map((m) => [m, m.weights[slot]]));
  const options = item.modifiers.flatMap((g) => {
    const n = g.obligatorio ? 1 : rand() < 0.3 ? Math.min(g.max, rand() < 0.2 ? 2 : 1) : 0;
    return [...g.opciones].sort(() => rand() - 0.5).slice(0, n).map((o) => ({ groupId: g.id, optionId: o.id }));
  });
  return { itemId: item.id, qty: weighted([[1, 78], [2, 18], [3, 4]]), options, note: rand() < 0.08 ? pick(["Sin cebolla", "Bien dorado", "Sin hielo", "Para llevar"]) : "" };
});
async function placeOrder(table, slot, method) {
  // Un p_key distinto cada 25 pedidos: el tope por IP (30 en 10 min) es para comensales, no para el demo.
  const placed = must(await service.rpc("place_table_order", {
    p_token: table.qr_token, p_name: pick(DINERS), p_items: linesFor(slot), p_note: rand() < 0.05 ? "Somos de cumpleaños 🎂" : "",
    p_method: method, p_key: `demo-seed-${Math.floor(orderNo++ / 25)}`,
  }));
  const order = must(await service.from("table_orders").select("id").eq("tracking_token", placed.trackingToken).single());
  if (method === "transferencia") must(await anonDiner.rpc("table_order_transfer_notice", { p_tracking: placed.trackingToken }));
  return { ...placed, id: order.id };
}
// Cada puesto mueve lo suyo: caja cobra o cancela, cocina prepara y termina, el mesero entrega.
const STEPS = [["pagado", "cajero"], ["en_preparacion", "cocina"], ["terminado", "cocina"], ["entregado", "mesero"]];
const advance = async (order, until) => {
  for (const [s, role] of STEPS) {
    must(await staff[role].rpc("set_table_order_status", { p_id: order.id, p_status: s }));
    if (s === until) return;
  }
};
const slotOf = (h) => (h < 12 ? 0 : h < 18 ? 1 : 2);
const payMethod = () => weighted([["efectivo", 40], ["tarjeta", 45], ["transferencia", 15]]);
// Horas de servicio (8 a 22 h) con picos de desayuno, comida y cena.
const HOURS = [[8, 4], [9, 9], [10, 8], [11, 4], [12, 3], [13, 6], [14, 10], [15, 8], [16, 4], [17, 3], [18, 4], [19, 7], [20, 9], [21, 5]];

// Historial: 75 días hasta hace una hora, más movimiento en fines de semana y conforme se acerca hoy.
const history = [];
for (let d = 75; d >= 0; d--) {
  const dow = new Date(mxAt(d, 12, 0) - MX).getUTCDay();
  const perDay = Math.round((dow === 0 || dow === 6 ? 22 : 13) * (0.75 + 0.35 * (1 - d / 75)) * (0.8 + rand() * 0.4));
  for (let i = 0; i < perDay; i++) {
    const t = mxAt(d, weighted(HOURS), Math.floor(rand() * 60));
    if (t < now - 60 * MIN) history.push(t);
  }
}
history.sort((a, b) => a - b);
for (const t of history) {
  const order = await placeOrder(pick(openTables), slotOf(new Date(t - MX).getUTCHours()), payMethod());
  if (rand() < 0.04) {
    must(await staff.cajero.rpc("set_table_order_status", { p_id: order.id, p_status: "cancelado" }));
    must(await service.from("table_orders").update({ created_at: iso(t), cancelled_at: iso(t + 12 * MIN) }).eq("id", order.id));
    continue;
  }
  await advance(order, "entregado");
  const paid = t + (2 + rand() * 8) * MIN;
  const preparing = paid + (1 + rand() * 3) * MIN;
  const ready = preparing + (7 + rand() * 16) * MIN;
  must(await service.from("table_orders").update({
    created_at: iso(t), paid_at: iso(paid), preparing_at: iso(preparing), ready_at: iso(ready), delivered_at: iso(ready + (1 + rand() * 4) * MIN),
    transfer_notice_at: order.paymentMethod === "transferencia" ? iso(t + MIN) : null,
  }).eq("id", order.id));
}

// Servicio en curso para Caja, Cocina y Mesas en vivo: [mesa, hace cuántos minutos, método, estado al que llega]
const LIVE = [
  ["Mesa 2", 3, "efectivo", null],
  ["Mesa 8", 5, "tarjeta", null],
  ["Mesa 5", 8, "transferencia", null],
  ["Barra 1", 11, "efectivo", "pagado"],
  ["Mesa 3", 14, "tarjeta", "pagado"],
  ["Mesa 7", 18, "efectivo", "en_preparacion"],
  ["Mesa 1", 22, "tarjeta", "en_preparacion"],
  ["Mesa 9", 29, "efectivo", "terminado"],
];
const slotNow = slotOf(new Date(now - MX).getUTCHours());
// Del más antiguo al más reciente, para que los folios crezcan con la hora.
for (const [name, ago, method, until] of [...LIVE].sort((a, b) => b[1] - a[1])) {
  const order = await placeOrder(tables.find((x) => x.name === name), slotNow, method);
  if (until) await advance(order, until);
  const t = now - ago * MIN;
  const stamps = { created_at: iso(t), transfer_notice_at: method === "transferencia" ? iso(t + MIN) : null };
  if (until) stamps.paid_at = iso(t + 2 * MIN);
  if (until === "en_preparacion" || until === "terminado") stamps.preparing_at = iso(t + 4 * MIN);
  if (until === "terminado") stamps.ready_at = iso(t + 20 * MIN);
  must(await service.from("table_orders").update(stamps).eq("id", order.id));
}
must(await service.from("invite_attempts").delete().like("key", "demo-seed-%"));

// Gastos fijos del restaurante (el costo de los platillos ya cuenta como costo de venta).
const restoExpenses = [];
for (let m = 2; m >= 0; m--) {
  const at = (day) => new Date(today.getFullYear(), today.getMonth() - m, day, 11).getTime();
  const add = (day, category, description, amount, method = "transferencia") => {
    if (at(day) <= now && at(day) >= now - 80 * DAY) restoExpenses.push({ date: iso(at(day)), category, description, amount, branch: null, method });
  };
  add(1, "renta", "Renta del local", 18000);
  add(3, "software", "Suscripción del sistema", 499, "tarjeta");
  add(6, "servicios", "Gas LP", 2600 + Math.round(rand() * 600), "efectivo");
  add(10, "servicios", "Luz, agua e internet", 3800 + Math.round(rand() * 700));
  add(12, "publicidad", "Anuncios en Instagram", 2000 + Math.round(rand() * 1000), "tarjeta");
  add(15, "nomina", "Nómina 1.ª quincena", 21000);
  add(18, "otros", "Mantenimiento de cafetera y refrigeración", 1200 + Math.round(rand() * 800));
  add(28, "nomina", "Nómina 2.ª quincena", 21000);
}
must(await db.from("expenses").insert(restoExpenses));

const restoOrders = (await db.from("table_orders").select("*", { count: "exact", head: true })).count;
const qr = tables.find((x) => x.name === "Mesa 4").qr_token;
console.log(`${boutiqueSummary}
Terraza Marea lista: ${restoOrders} pedidos de mesa (${LIVE.length} en curso), ${openTables.length} mesas activas, ${menu.length} platillos disponibles, ${restoExpenses.length} gastos.

Contraseña de todas las cuentas: Prueba123!
  Dueña de los dos negocios:  ${OWNER}
  Vendedora (Boutique Marea): ${SELLER} (Plaza Andares)
${RESTO_STAFF.map(([email, , role]) => `  ${role.padEnd(26)}${email}`).join("\n")}
Menú del comensal (Mesa 4): /m/${qr}`);
