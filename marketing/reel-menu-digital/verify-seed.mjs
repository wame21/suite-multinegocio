// Verificación de la Tarea 2: la carta pública del demo trae 3 categorías, 8 platillos con foto y la paleta.
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
process.loadEnvFile(".env.local");
const demo = JSON.parse(readFileSync("marketing/reel-menu-digital/out/demo.json", "utf8"));
const anon = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
const { data, error } = await anon.rpc("public_menu", { p_token: demo.cartaToken });
if (error) throw error;
const items = data.categories.flatMap((c) => c.items);
const fails = [];
if (data.categories.length !== 3) fails.push(`categorías: ${data.categories.length}`);
if (items.length !== 8) fails.push(`platillos: ${items.length}`);
const sinFoto = items.filter((i) => !i.photo).map((i) => i.name);
if (sinFoto.length) fails.push(`sin foto: ${sinFoto.join(", ")}`);
if (data.design?.palette?.accent !== "#ea580c") fails.push(`acento: ${data.design?.palette?.accent}`);
if (!data.design?.cover) fails.push("sin portada");
console.log(fails.length ? `FALLA\n${fails.join("\n")}` : "OK");
process.exit(fails.length ? 1 : 0);
