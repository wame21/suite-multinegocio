// Capturas de la app real para el reel: el comensal de la Mesa 4 pide, la caja cobra, la cocina prepara y el comensal
// llama al mesero. Necesita el next dev en :3000, out/demo.json (seed.mjs) y DEMO_OWNER_* en .env.local.
// Uso: node marketing/reel-menu-digital/capture.mjs   → out/capturas/*.png (15)
import { execSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { chromium } from "playwright-core";

const DIR = "marketing/reel-menu-digital";
const OUT = `${DIR}/out/capturas`;
const APP = "http://localhost:3000";
process.loadEnvFile(".env.local");
const demo = JSON.parse(readFileSync(`${DIR}/out/demo.json`, "utf8"));
const id = demo.businessId;
if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error("demo.json sin businessId válido");
const must = ({ data, error }) => {
  if (error) throw new Error(error.message);
  return data;
};
const sql = (q) => execSync(`node_modules\\.bin\\supabase.CMD db query --linked "${q.replace(/\s+/g, " ")}"`, { encoding: "utf8" });
mkdirSync(OUT, { recursive: true });

// 1. Limpieza: lo que dejó una captura anterior no debe salir en pantalla.
sql(`update table_orders set status = 'cancelado', cancelled_at = now() where business_id = '${id}' and status not in ('entregado', 'cancelado')`);
sql(`update table_calls set attended_at = now() where business_id = '${id}' and attended_at is null`);

// 2. Pedidos de fondo (Mesas 1 y 6) ya en preparación, para que la cocina no se vea vacía.
const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const owner = createClient(url, key, { auth: { persistSession: false } });
must(await owner.auth.signInWithPassword({ email: process.env.DEMO_OWNER_EMAIL, password: process.env.DEMO_OWNER_PASSWORD }));
const anon = createClient(url, key, { auth: { persistSession: false } });
const menu = must(await owner.from("menu_items").select("id, name, modifiers").eq("business_id", id));
const line = (name) => {
  const item = menu.find((m) => m.name === name);
  return { itemId: item.id, qty: 1, options: item.modifiers.filter((g) => g.obligatorio).map((g) => ({ groupId: g.id, optionId: g.opciones[0].id })) };
};
for (const [mesa, diner, dishes] of [["Mesa 1", "Carlos", ["Hot cakes", "Latte de vainilla"]], ["Mesa 6", "Mariana", ["Frappé de moka"]]]) {
  const placed = must(await anon.functions.invoke("table-order", {
    body: { token: demo.mesas[mesa], name: diner, items: dishes.map(line), method: "tarjeta" },
  }));
  const order = must(await owner.from("table_orders").select("id").eq("business_id", id).eq("folio", placed.folio).single());
  for (const status of ["pagado", "en_preparacion"]) must(await owner.rpc("set_table_order_status", { p_id: order.id, p_status: status }));
}

// 3. Navegador: comensal en celular, dueña en laptop.
const browser = await chromium.launch({ channel: "msedge" });
const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, locale: "es-MX" })).newPage();
const laptop = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, locale: "es-MX" })).newPage();

// Captura con la página quieta: sin el indicador de Next y con todas las imágenes visibles ya cargadas.
async function shot(page, name) {
  await page.waitForLoadState("networkidle");
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
  await page.waitForTimeout(600);
  const broken = await page.evaluate(() => [...document.images]
    .filter((i) => { const r = i.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && r.width > 0; })
    .filter((i) => !i.complete || i.naturalWidth === 0).map((i) => i.src));
  if (broken.length) throw new Error(`${name}: imágenes sin cargar: ${broken.join(", ")}`);
  await page.screenshot({ path: `${OUT}/${name}.png` });
  console.log(`captura: ${name}`);
}

// Dueña: entra por el login de la app.
await laptop.goto(`${APP}/login`);
await laptop.getByRole("tab", { name: "Entrar" }).click();
await laptop.locator("#email").fill(process.env.DEMO_OWNER_EMAIL);
await laptop.locator("#password").fill(process.env.DEMO_OWNER_PASSWORD);
await laptop.locator("#password").press("Enter");
await laptop.waitForURL((u) => !u.pathname.startsWith("/login"));

// Comensal: bienvenida, menú, platillo, carrito y pago.
await phone.goto(`${APP}/m/${demo.mesa4Token}`);
await phone.locator("#comensal-nombre").waitFor();
await phone.locator("#comensal-nombre").fill("Ana");
await shot(phone, "m-bienvenida");
await phone.getByRole("button", { name: "Ver el menú" }).click();
await phone.getByText("Chilaquiles").first().waitFor();
await shot(phone, "m-menu-1");
// El menú muestra una categoría a la vez; las pestañas son lo primero con ese texto.
const tab = (name) => phone.getByText(name, { exact: true }).first().click();
await tab("Café");
await phone.getByText("Capuchino").first().waitFor();
await shot(phone, "m-menu-2");
await tab("Desayunos");
await phone.getByText("Chilaquiles").first().click();
await phone.getByText("Verde", { exact: true }).click();
await shot(phone, "m-platillo");
await phone.getByRole("button", { name: /Agregar 1 al carrito/ }).click();
await tab("Café");
await phone.getByText("Capuchino").first().click();
await phone.getByText("Chico (12 oz)").click();
await phone.getByRole("button", { name: /Agregar 1 al carrito/ }).click();
await phone.getByRole("button", { name: /Ver carrito/ }).click();
await shot(phone, "m-carrito");
await phone.getByRole("button", { name: "Continuar al pago" }).click();
await phone.getByText("Tarjeta", { exact: true }).click();
await phone.getByRole("button", { name: "Enviar pedido" }).click();
await phone.waitForURL(/\/pedido\//);

// Caja confirma el pago y el seguimiento lo muestra.
await laptop.goto(`${APP}/caja`);
await laptop.getByRole("button", { name: "Confirmar pago y enviar a cocina" }).first().waitFor();
await shot(laptop, "caja");
await laptop.getByRole("button", { name: "Confirmar pago y enviar a cocina" }).first().click();
await phone.getByText("Pago confirmado").first().waitFor({ timeout: 20_000 });
await shot(phone, "m-seguimiento-pagado");

// Cocina: el pedido aparece en "Nuevos"; al empezar a prepararlo, el comensal lo ve.
await laptop.goto(`${APP}/cocina`);
await laptop.getByRole("button", { name: "Empezar a preparar" }).first().waitFor();
await shot(laptop, "cocina");
await laptop.getByRole("button", { name: "Empezar a preparar" }).first().click();
await phone.getByText("Estamos preparando tu pedido").waitFor({ timeout: 20_000 });
await shot(phone, "m-seguimiento-preparando");

// Llamar al mesero y verlo en el plano en vivo.
await phone.goto(`${APP}/m/${demo.mesa4Token}`);
const name = phone.locator("#comensal-nombre");
if (await name.isVisible().catch(() => false)) {
  await name.fill("Ana");
  await phone.getByRole("button", { name: "Ver el menú" }).click();
}
await phone.getByRole("button", { name: "Llamar al mesero" }).first().click();
await phone.getByRole("button", { name: "Quiero pedir algo más" }).click();
await phone.getByRole("dialog").locator("button[type=submit]").click();
await phone.getByText("Tu mesero ya fue avisado").waitFor({ timeout: 20_000 });
await shot(phone, "m-llamar");
await laptop.goto(`${APP}/mesas-en-vivo`);
await laptop.getByText("Mesa 4").first().waitFor();
await shot(laptop, "salon");

// El extra (ERP; la caja ya se capturó con el pedido por cobrar) y la carta pública.
for (const page of ["finanzas", "reportes"]) {
  await laptop.goto(`${APP}/${page}`);
  await shot(laptop, page);
}
await phone.goto(`${APP}/carta/${demo.cartaToken}`);
await phone.getByText("Chilaquiles").first().waitFor();
await shot(phone, "carta");

await browser.close();
