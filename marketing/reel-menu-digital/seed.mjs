// Restaurante demo "Terraza Marea" para el reel, en la nube de pruebas. Idempotente: cada paso revisa si ya está hecho.
// Entra como la dueña (DEMO_OWNER_* en .env.local) y usa las mismas RPC y políticas que la app; lo único que no
// puede hacer una sesión (aprobar el negocio y mover fechas de pedidos al pasado) va por la CLI de Supabase.
// Uso: node marketing/reel-menu-digital/seed.mjs   (las fotos van en out/fotos/, ver fotos.json)
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const DIR = "marketing/reel-menu-digital";
const OUT = `${DIR}/out`;
const NAME = "Terraza Marea";
process.loadEnvFile(".env.local");
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: false },
});
const must = ({ data, error }) => {
  if (error) throw new Error(error.message);
  return data;
};
// SQL como postgres: solo para lo que la sesión no puede hacer. El id ya viene validado como uuid.
const sql = (q) => execSync(`node_modules\\.bin\\supabase.CMD db query --linked "${q.replace(/\s+/g, " ")}"`, { encoding: "utf8" });

const opt = (id, nombre, precio_extra = 0) => ({ id, nombre, precio_extra, disponible: true });
const group = (id, nombre, obligatorio, max, opciones) => ({ id, nombre, obligatorio, min: obligatorio ? 1 : 0, max, opciones });
const TAMANO = group("tamano", "Tamaño", true, 1, [opt("chico", "Chico (12 oz)"), opt("grande", "Grande (16 oz)", 10)]);
const LECHE = group("leche", "Leche", false, 1, [opt("entera", "Entera"), opt("deslactosada", "Deslactosada"), opt("almendra", "Almendra", 12), opt("avena", "Avena", 12)]);
// [categoría, [[nombre, descripción, precio, costo, modificadores, foto]]]; sale de MENU en scripts/demo-seed.mjs.
const MENU = [
  ["Desayunos", [
    ["Chilaquiles", "Con crema, queso fresco y cebolla morada", 115, 32, [
      group("salsa", "Salsa", true, 1, [opt("verde", "Verde"), opt("roja", "Roja"), opt("divorciados", "Divorciados")]),
      group("proteina", "Proteína", false, 1, [opt("pollo", "Pollo", 25), opt("huevo", "Huevo estrellado", 15), opt("arrachera", "Arrachera", 45)]),
    ], "chilaquiles.jpg"],
    ["Hot cakes", "Tres piezas con mantequilla y miel de maple", 89, 18, [
      group("toppings", "Toppings", false, 2, [opt("frutos", "Frutos rojos", 18), opt("nutella", "Nutella", 22), opt("tocino", "Tocino", 20)]),
    ], "hot-cakes.jpg"],
  ]],
  ["Café", [
    ["Capuchino", "Espresso doble con leche espumada", 58, 13, [TAMANO, LECHE], "capuchino.jpg"],
    ["Latte de vainilla", "Espresso, leche vaporizada y jarabe de vainilla", 64, 15, [TAMANO, LECHE], "latte.jpg"],
    ["Chocolate caliente", "Chocolate de Oaxaca con leche", 55, 14, [TAMANO, LECHE], "chocolate.jpg"],
  ]],
  ["Bebidas frías", [
    ["Frappé de moka", "Con crema batida", 72, 18, [TAMANO, LECHE], "frappe.jpg"],
    ["Limonada", "Recién hecha", 42, 8, [
      group("agua", "Agua", true, 1, [opt("natural", "Natural"), opt("mineral", "Mineral", 5)]),
      group("sabor", "Sabor", false, 1, [opt("pepino", "Pepino con chía"), opt("fresa", "Fresa", 8)]),
    ], "limonada.jpg"],
    ["Jugo de naranja", "Recién exprimido", 48, 14, [TAMANO], "jugo.jpg"],
  ]],
];
// Los chilaquiles se suben a mano desde el editor de platillos: es la prueba en navegador de la subida de fotos.
const MANUAL = "chilaquiles.jpg";

// Achica a 1600 px de ancho en JPEG (el bucket acepta solo JPEG de 2 MB o menos) y sube con la sesión de la dueña.
function shrink(file) {
  mkdirSync(`${OUT}/fotos/web`, { recursive: true });
  const dst = `${OUT}/fotos/web/${file}`;
  execSync(`ffmpeg -v error -y -i "${OUT}/fotos/${file}" -vf "scale='min(1600,iw)':-2" -q:v 3 "${dst}"`);
  return dst;
}
async function upload(businessId, file) {
  const path = `${businessId}/${randomUUID()}.jpg`;
  must(await db.storage.from("platillos").upload(path, readFileSync(shrink(file)), { contentType: "image/jpeg" }));
  return db.storage.from("platillos").getPublicUrl(path).data.publicUrl;
}

must(await db.auth.signInWithPassword({ email: process.env.DEMO_OWNER_EMAIL, password: process.env.DEMO_OWNER_PASSWORD }));

// 1. Negocio, aprobado y pagado por un año, como negocio activo de la dueña.
let biz = must(await db.rpc("my_businesses")).find((b) => b.name === NAME && b.role === "dueno");
const id = biz?.id ?? must(await db.rpc("create_business", {
  p_name: NAME, p_kind: "restaurante", p_tables: 0,
  p_profile: { legalName: NAME, city: "Guadalajara, Jalisco", address: "Av. Chapultepec 215, Americana", phone: "3310000200" },
}));
if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error(`id inesperado: ${id}`);
if (biz?.state !== "activa") {
  sql(`update businesses set approved_at = coalesce(approved_at, now()), paid_until = now() + interval '1 year' where id = '${id}' and name = '${NAME}'`);
}
must(await db.rpc("set_active_business", { p_id: id }));
biz = must(await db.rpc("my_businesses")).find((b) => b.id === id);
if (biz.state !== "activa") throw new Error(`el negocio quedó en estado ${biz.state}`);
console.log(`negocio ${NAME}: ${id} (${biz.state})`);

// 2. Menú y mesas, solo la primera vez.
if (!must(await db.from("menu_categories").select("id").eq("business_id", id)).length) {
  for (const [ci, [name, items]] of MENU.entries()) {
    const cat = must(await db.from("menu_categories").insert({ business_id: id, name, sort: ci }).select().single());
    for (const [ii, [item, description, price, cost, modifiers]] of items.entries()) {
      const it = must(await db.from("menu_items")
        .insert({ business_id: id, category_id: cat.id, name: item, description, price, sort: ii, modifiers }).select().single());
      must(await db.from("menu_item_costs").insert({ business_id: id, item_id: it.id, cost }));
    }
  }
  must(await db.from("dining_tables").insert(Array.from({ length: 8 }, (_, i) => (
    { business_id: id, name: `Mesa ${i + 1}`, area: i < 5 ? "Salón" : "Terraza", sort: i + 1 }))));
  console.log("menú y mesas sembrados");
}

// 3. Fotos de los platillos que aún no tienen y cuyo archivo ya está en out/fotos/.
const items = must(await db.from("menu_items").select("id, name, photo").eq("business_id", id));
const files = Object.fromEntries(MENU.flatMap(([, list]) => list.map((r) => [r[0], r[5]])));
for (const it of items) {
  const file = files[it.name];
  if (it.photo || file === MANUAL || !existsSync(`${OUT}/fotos/${file}`)) continue;
  must(await db.from("menu_items").update({ photo: await upload(id, file) }).eq("id", it.id));
  console.log(`foto: ${it.name}`);
}

// 4. Configuración del restaurante: cobro, bienvenida y diseño (paleta verificada legible el 2026-12-09).
const current = must(await db.from("settings").select("value").eq("business_id", id).eq("key", "restaurant").single()).value;
const cover = current.design?.cover ?? (existsSync(`${OUT}/fotos/portada.jpg`) ? await upload(id, "portada.jpg") : null);
must(await db.from("settings").update({ value: {
  ...current,
  cardAtTable: true,
  methods: ["efectivo", "tarjeta", "transferencia"],
  transfer: { bank: "BBVA", holder: "Terraza Marea S.A. de C.V.", clabe: "012320001234567895" },
  folioPrefix: "T",
  welcome: "¡Bienvenido a Terraza Marea! Pide desde tu mesa y te avisamos cuando esté listo.",
  design: { cover, palette: { background: "#fff7ed", card: "#ffffff", text: "#1c1917", accent: "#ea580c" } },
} }).eq("business_id", id).eq("key", "restaurant").select());

// 5. Una semana de pedidos entregados para que finanzas y reportes no salgan vacíos (12 < tope de 30 por IP).
const tables = must(await db.from("dining_tables").select("name, qr_token").eq("business_id", id).order("sort"));
const orders = must(await db.from("table_orders").select("id").eq("business_id", id));
if (orders.length < 10) {
  const menu = must(await db.from("menu_items").select("id, modifiers").eq("business_id", id));
  const anon = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
  const NAMES = ["Ana", "Carlos", "Fer", "Diego", "Mariana", "Pablo", "Sofía", "Andrés", "Lupita", "Iván", "Renata", "Toño"];
  for (let n = 0; n < 12; n++) {
    const lines = [0, 1].slice(0, 1 + (n % 2)).map((k) => {
      const item = menu[(n * 3 + k * 5) % menu.length];
      // Una opción por grupo obligatorio: la primera disponible.
      const options = item.modifiers.filter((g) => g.obligatorio).map((g) => ({ groupId: g.id, optionId: g.opciones[0].id }));
      return { itemId: item.id, qty: 1 + (n % 3 === 0), options };
    });
    const placed = must(await anon.functions.invoke("table-order", {
      body: { token: tables[n % tables.length].qr_token, name: NAMES[n], items: lines, method: "tarjeta" },
    }));
    // La Edge Function no devuelve el id: se busca por folio, que es único por negocio.
    const order = must(await db.from("table_orders").select("id").eq("business_id", id).eq("folio", placed.folio).single());
    for (const status of ["pagado", "en_preparacion", "terminado", "entregado"]) {
      must(await db.rpc("set_table_order_status", { p_id: order.id, p_status: status }));
    }
  }
  sql(`with o as (select id, row_number() over (order by created_at) n from table_orders where business_id = '${id}' and status = 'entregado'),
    b as (select id, (date_trunc('day', now() at time zone 'America/Mexico_City') - make_interval(days => 1 + mod(n, 7)::int)
      + make_interval(hours => 9 + mod(n * 5, 12)::int, mins => mod(n * 17, 60)::int)) at time zone 'America/Mexico_City' t from o)
    update table_orders x set created_at = b.t, paid_at = b.t + interval '2 min', preparing_at = b.t + interval '5 min',
      ready_at = b.t + interval '18 min', delivered_at = b.t + interval '22 min' from b where x.id = b.id`);
  console.log("historial: 12 pedidos en los 7 días anteriores");
}

// 6. Lo que leen capture.mjs y reel.html.
const carta = must(await db.from("businesses").select("catalog_token").eq("id", id).single()).catalog_token;
mkdirSync(OUT, { recursive: true });
writeFileSync(`${OUT}/demo.json`, JSON.stringify({
  businessId: id,
  mesa4Token: tables.find((t) => t.name === "Mesa 4").qr_token,
  cartaToken: carta,
  mesas: Object.fromEntries(tables.map((t) => [t.name, t.qr_token])),
}, null, 2));
console.log(`listo: ${OUT}/demo.json`);
