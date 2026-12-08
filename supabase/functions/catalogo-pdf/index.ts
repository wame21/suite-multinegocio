// Genera el catálogo en PDF de una boutique (menudeo y mayoreo) a partir de catalog_items, la única fuente de lo publicable.
// · Modo cron: POST {"mode":"cron"} con `Authorization: Bearer <CATALOG_CRON_SECRET>` (lo manda pg_cron cada 10 minutos).
//   Recorre las boutique activas y regenera solo el PDF cuya huella cambió.
// · Modo usuario: POST {"kind":"menudeo"|"mayoreo"} con el JWT de un dueño o encargado. El negocio sale del JWT (nunca del
//   cuerpo); regenera si la huella cambió y devuelve una URL firmada de 60 s del PDF.
// Las fotos y el logo se leen de Storage por RUTA con service_role; jamás se pide por HTTP la URL guardada (evita SSRF).
// Se despliega con verify_jwt = false (el Bearer del cron no es un JWT): la autenticación se comprueba aquí. Los errores no
// revelan detalles internos.
import { withSupabase } from "npm:@supabase/server@1.9.1";
import { createContextClient, verifyAuth } from "npm:@supabase/server@1.9.1/core";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { PDFDocument, type PDFFont, type PDFImage, type PDFPage, rgb, StandardFonts } from "npm:pdf-lib@1.17.1";
import qrcode from "npm:qrcode-generator@1.4.4";
import { readJson } from "../table-order/request.ts";

type Kind = "menudeo" | "mayoreo";
type Variant = { variantKey: string; color: string; size: string };
type Item = { id: string; sku: string; name: string; category: string; price: number; prices: Record<string, number> | null; variants: Variant[] };
type Tier = { id: string; name: string; minPieces: number };
type Biz = { id: string; name: string; catalog_token: string };

const KINDS: Kind[] = ["menudeo", "mayoreo"];
const MAX_BODY = 1024;
const MAX_PRODUCTS = 300; // shortcut: lo que pase de aquí se omite (y se registra); súbelo si un negocio lo necesita
const MAX_PHOTO_BYTES = 2 * 1024 * 1024 + 1024; // el bucket `productos` ya limita a 2 MB
const MAX_IMAGE_TOTAL = 35 * 1024 * 1024; // el bucket `catalogos` admite 50 MB: deja margen para el texto
const CRON_BUDGET_MS = 100_000; // lo que no alcance se atiende en la siguiente vuelta
const SAFE_ID = /^[\w-]{1,64}$/;

const sha256 = async (s: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));

// --- Autenticación ---------------------------------------------------------------------------------------------------
// Tiempo constante: se comparan los SHA-256 (misma longitud) byte a byte sin salir antes de tiempo.
async function secretOk(header: string | null): Promise<boolean> {
  const secret = Deno.env.get("CATALOG_CRON_SECRET");
  if (!secret || secret.length < 16) return false; // sin secreto configurado el cron queda cerrado
  const [a, b] = await Promise.all([sha256(secret), sha256(header?.startsWith("Bearer ") ? header.slice(7) : "")]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

// Misma regla que public.membership(): aprobado, sin suspender, en prueba / pagado / hasta 3 días de gracia.
function activo(b: { approved_at: string | null; suspended_at: string | null; paid_until: string | null; trial_ends_at: string }): boolean {
  if (!b.approved_at || b.suspended_at) return false;
  return b.paid_until ? Date.now() <= new Date(b.paid_until).getTime() + 3 * 86_400_000 : Date.now() < new Date(b.trial_ends_at).getTime();
}

function siteOrigin(): string | null {
  try {
    const u = new URL(Deno.env.get("SITE_URL") ?? "");
    return u.protocol === "https:" || ["localhost", "127.0.0.1"].includes(u.hostname) ? u.origin : null;
  } catch {
    return null;
  }
}

// --- Imágenes (Storage por ruta, nunca por URL) ----------------------------------------------------------------------
async function readObject(admin: SupabaseClient, bucket: string, path: string, max: number): Promise<Uint8Array | null> {
  const { data, error } = await admin.storage.from(bucket).download(path);
  if (error || !data || data.size > max) return null;
  return new Uint8Array(await data.arrayBuffer());
}

async function embed(doc: PDFDocument, bytes: Uint8Array): Promise<PDFImage | null> {
  try {
    if (bytes[0] === 0xff && bytes[1] === 0xd8) return await doc.embedJpg(bytes);
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return await doc.embedPng(bytes);
  } catch { /* imagen corrupta: se omite */ }
  return null; // WebP u otros formatos que pdf-lib no soporta
}

// El logo se guarda como URL pública `.../logos/{negocio}/{archivo}`; solo se usa la ruta, y solo si es de este negocio.
function logoPath(url: unknown, businessId: string): string | null {
  if (typeof url !== "string") return null;
  const tail = url.split("/logos/")[1]?.split("?")[0];
  let path = "";
  try {
    path = tail ? decodeURIComponent(tail) : "";
  } catch { /* URL mal formada */ }
  return path.startsWith(`${businessId}/`) && !path.includes("..") ? path : null;
}

// --- Texto -----------------------------------------------------------------------------------------------------------
// Las fuentes estándar solo codifican WinAnsi: lo demás (emojis, etc.) se descarta en vez de romper el PDF.
const clean = (font: PDFFont, s: string) => {
  const ok = new Set(font.getCharacterSet());
  return [...String(s ?? "").replace(/\s+/g, " ").trim()].filter((c) => ok.has(c.codePointAt(0)!)).join("");
};

function wrap(font: PDFFont, text: string, size: number, width: number, maxLines: number): string[] {
  const lines: string[] = [];
  let cur = "";
  for (const w of text.split(" ").filter(Boolean)) {
    if (font.widthOfTextAtSize(cur ? `${cur} ${w}` : w, size) <= width) {
      cur = cur ? `${cur} ${w}` : w;
      continue;
    }
    if (cur) lines.push(cur);
    cur = "";
    for (const ch of w) { // palabra más ancha que la línea: se parte por letras
      if (cur && font.widthOfTextAtSize(cur + ch, size) > width) { lines.push(cur); cur = ""; }
      cur += ch;
    }
  }
  if (cur) lines.push(cur);
  if (lines.length <= maxLines) return lines;
  let last = lines[maxLines - 1];
  while (last && font.widthOfTextAtSize(`${last}...`, size) > width) last = last.slice(0, -1);
  return [...lines.slice(0, maxLines - 1), `${last}...`];
}

const money = new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN", minimumFractionDigits: 0, maximumFractionDigits: 2 });
const fecha = () => new Date().toLocaleDateString("es-MX", { day: "numeric", month: "long", year: "numeric", timeZone: "America/Mexico_City" });

// --- PDF -------------------------------------------------------------------------------------------------------------
const W = 595, H = 842, M = 36, GAP = 14;
const CARD_W = (W - 2 * M - GAP) / 2, CARD_H = 200, PHOTO_W = 118, TOP = H - M - 22, BOTTOM = M + 18;
const INK = rgb(0.1, 0.1, 0.12), MUTED = rgb(0.42, 0.42, 0.46), LINE = rgb(0.86, 0.86, 0.88), ACCENT = rgb(0.13, 0.35, 0.33);

// El QR se dibuja como cuadritos vectoriales (sin codificar imagen).
function drawQr(page: PDFPage, text: string, x: number, y: number, size: number) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount(), cell = size / n;
  page.drawRectangle({ x: x - 6, y: y - 6, width: size + 12, height: size + 12, color: rgb(1, 1, 1) });
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.isDark(r, c)) page.drawRectangle({ x: x + c * cell, y: y + size - (r + 1) * cell, width: cell + 0.2, height: cell + 0.2, color: INK });
    }
  }
}

function drawCard(page: PDFPage, img: PDFImage, it: Item, kind: Kind, tiers: Tier[], reg: PDFFont, bold: PDFFont, x: number, top: number) {
  page.drawRectangle({ x, y: top - CARD_H, width: CARD_W, height: CARD_H, borderColor: LINE, borderWidth: 0.8 });
  const s = Math.min((PHOTO_W - 8) / img.width, (CARD_H - 16) / img.height);
  page.drawImage(img, { x: x + 4 + (PHOTO_W - 8 - img.width * s) / 2, y: top - 8 - img.height * s, width: img.width * s, height: img.height * s });

  const tx = x + PHOTO_W + 6, tw = CARD_W - PHOTO_W - 14;
  let y = top - 16;
  const line = (t: string, f: PDFFont, size: number, color = INK, lead = size + 3) => {
    page.drawText(t, { x: tx, y, size, font: f, color });
    y -= lead;
  };
  for (const l of wrap(bold, clean(bold, it.name), 10, tw, 3)) line(l, bold, 10);
  y -= 2;
  line(clean(bold, it.sku), bold, 15, ACCENT, 20);
  line(money.format(it.price), bold, 12, INK, 15);
  if (kind === "mayoreo" && it.prices) {
    for (const t of tiers) {
      const p = it.prices[t.id];
      if (p === undefined || (p === it.price && t.minPieces <= 1)) continue; // el nivel base ya es el precio de lista
      line(`${t.minPieces}+ pzas  ${money.format(p)}`, reg, 9, INK, 12);
    }
  }
  y -= 4;
  // Tallas disponibles por color, en el orden en que llegan de catalog_items.
  const bySize = new Map<string, string[]>();
  for (const v of it.variants) bySize.set(v.color, [...(bySize.get(v.color) ?? []), v.size]);
  const rows = [...bySize].flatMap(([c, sizes]) => wrap(reg, clean(reg, `${c}: ${sizes.join(" ")}`), 8, tw, 2));
  for (const l of rows.slice(0, Math.max(1, Math.floor((y - (top - CARD_H) - 8) / 10)))) line(l, reg, 8, MUTED, 10);
}

async function buildPdf(admin: SupabaseClient, biz: Biz, kind: Kind, items: Item[], tiers: Tier[], logoFile: string | null, link: string | null) {
  const doc = await PDFDocument.create();
  const reg = await doc.embedFont(StandardFonts.Helvetica), bold = await doc.embedFont(StandardFonts.HelveticaBold);

  // Fotos: se leen del almacén por ruta, de 8 en 8; las que fallan se omiten junto con su producto.
  const photos = new Map<string, PDFImage>();
  let total = 0, skipped = 0;
  const list = items.filter((it) => SAFE_ID.test(it.id));
  for (let i = 0; i < list.length; i += 8) {
    const chunk = list.slice(i, i + 8);
    const got = await Promise.all(chunk.map((it) => readObject(admin, "productos", `${biz.id}/${it.id}.jpg`, MAX_PHOTO_BYTES)));
    for (const [j, bytes] of got.entries()) {
      const img = bytes && total + bytes.length <= MAX_IMAGE_TOTAL ? await embed(doc, bytes) : null;
      if (img) { photos.set(chunk[j].id, img); total += bytes!.length; } else skipped++;
    }
  }
  if (skipped) console.warn(`catalogo-pdf ${biz.id}/${kind}: ${skipped} productos omitidos por foto ilegible o fuera de presupuesto`);
  const logoBytes = logoFile ? await readObject(admin, "logos", logoFile, MAX_PHOTO_BYTES) : null;
  const logo = logoBytes ? await embed(doc, logoBytes) : null;

  const name = clean(bold, biz.name) || "Catálogo";
  const stamp = `Precios y existencias al ${fecha()}`;
  const title = kind === "mayoreo" ? "Catálogo de mayoreo" : "Catálogo de menudeo";
  doc.setTitle(`${name} - ${title}`);
  doc.setCreator("Boutique ERP");

  // Portada
  const cover = doc.addPage([W, H]);
  const centered = (t: string, y: number, f: PDFFont, size: number, color = INK) =>
    cover.drawText(t, { x: (W - f.widthOfTextAtSize(t, size)) / 2, y, size, font: f, color });
  let y = H - 150;
  if (logo) {
    const s = Math.min(200 / logo.width, 120 / logo.height, 1);
    cover.drawImage(logo, { x: (W - logo.width * s) / 2, y: y - logo.height * s, width: logo.width * s, height: logo.height * s });
    y -= logo.height * s + 40;
  }
  for (const l of wrap(bold, name, 32, W - 2 * M, 3)) { centered(l, y, bold, 32); y -= 38; }
  y -= 8;
  centered(title, y, reg, 18, ACCENT);
  centered(stamp, y - 26, reg, 12, MUTED);
  if (link) {
    drawQr(cover, link, (W - 150) / 2, 190, 150);
    centered("Escanea para ver el catálogo en línea", 160, reg, 11, MUTED);
    wrap(reg, link, 9, W - 2 * M, 2).forEach((l, i) => centered(l, 144 - i * 12, reg, 9, MUTED));
  }

  // Productos agrupados por categoría
  let page: PDFPage | null = null;
  let col = 0;
  y = 0;
  const newPage = () => {
    page = doc.addPage([W, H]);
    page.drawText(name, { x: M, y: H - M, size: 9, font: bold, color: ACCENT });
    const r = clean(reg, `${title} - ${stamp}`);
    page.drawText(r, { x: W - M - reg.widthOfTextAtSize(r, 8), y: H - M, size: 8, font: reg, color: MUTED });
    y = TOP;
    col = 0;
  };
  const heading = (c: string, cont: boolean) => {
    page!.drawText(clean(bold, c) + (cont ? " (continúa)" : ""), { x: M, y: y - 14, size: 14, font: bold, color: INK });
    page!.drawLine({ start: { x: M, y: y - 20 }, end: { x: W - M, y: y - 20 }, thickness: 0.8, color: ACCENT });
    y -= 30;
  };

  const byCat = new Map<string, Item[]>();
  for (const it of list) if (photos.has(it.id)) byCat.set(it.category || "Otros", [...(byCat.get(it.category || "Otros") ?? []), it]);
  let products = 0;
  for (const [c, group] of byCat) {
    if (col !== 0) { y -= CARD_H + GAP; col = 0; }
    if (!page || y - 30 - CARD_H < BOTTOM) newPage();
    heading(c, false);
    for (const it of group) {
      if (col === 0 && y - CARD_H < BOTTOM) { newPage(); heading(c, true); }
      drawCard(page!, photos.get(it.id)!, it, kind, tiers, reg, bold, M + col * (CARD_W + GAP), y);
      products++;
      if (++col === 2) { col = 0; y -= CARD_H + GAP; }
    }
  }

  const pages = doc.getPageCount();
  doc.getPages().slice(1).forEach((p, i) => {
    const t = `${i + 1} / ${pages - 1}`;
    p.drawText(t, { x: (W - reg.widthOfTextAtSize(t, 8)) / 2, y: M - 8, size: 8, font: reg, color: MUTED });
  });
  return { bytes: await doc.save(), pages, products };
}

// --- Sincronización --------------------------------------------------------------------------------------------------
type Outcome = "igual" | "generado" | "vacio";

async function sync(admin: SupabaseClient, biz: Biz, kind: Kind, origin: string | null): Promise<Outcome> {
  const path = `${biz.id}/${kind}.pdf`;
  const link = origin ? `${origin}/c/${biz.catalog_token}${kind === "mayoreo" ? "?tipo=mayoreo" : ""}` : null;
  // La huella va primero: si lo publicable cambia mientras se genera, la siguiente vuelta lo detecta y regenera. Se le suma
  // un resumen del enlace del PDF (token + sitio) porque regenerar el token también deja obsoleto el QR impreso.
  const { data: base, error } = await admin.rpc("catalog_fingerprint", { p_business: biz.id, p_kind: kind });
  if (error || !base) throw new Error("catalog_fingerprint falló");
  const tag = [...(await sha256(link ?? "")).slice(0, 4)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const fp = `${base}:${tag}`;
  const { data: row } = await admin.from("catalogs").select("fingerprint").eq("business_id", biz.id).eq("kind", kind).maybeSingle();
  if (row?.fingerprint === fp) return "igual";

  const empty = async (): Promise<Outcome> => {
    if (row) {
      await admin.storage.from("catalogos").remove([path]);
      await admin.from("catalogs").delete().eq("business_id", biz.id).eq("kind", kind);
    }
    return "vacio";
  };
  const { data: items, error: e1 } = await admin.rpc("catalog_items", { p_business: biz.id, p_kind: kind });
  if (e1) throw new Error("catalog_items falló");
  const published = (items ?? []) as Item[];
  if (!published.length) return await empty();
  if (published.length > MAX_PRODUCTS) console.warn(`catalogo-pdf ${biz.id}/${kind}: ${published.length - MAX_PRODUCTS} productos fuera del límite de ${MAX_PRODUCTS}`);

  const tiers = kind === "mayoreo" ? (((await admin.rpc("catalog_tiers", { p_business: biz.id })).data ?? []) as Tier[]) : [];
  const { data: prof } = await admin.from("settings").select("value").eq("business_id", biz.id).eq("key", "profile").maybeSingle();
  const out = await buildPdf(admin, biz, kind, published.slice(0, MAX_PRODUCTS), tiers, logoPath(prof?.value?.logoUrl, biz.id), link);
  if (!out.products) {
    console.warn(`catalogo-pdf ${biz.id}/${kind}: ningún producto tiene una foto legible`);
    return await empty();
  }
  const up = await admin.storage.from("catalogos").upload(path, out.bytes, { contentType: "application/pdf", upsert: true });
  if (up.error) throw new Error("no se pudo subir el PDF");
  const { error: e2 } = await admin.from("catalogs").upsert(
    { business_id: biz.id, kind, fingerprint: fp, path, products: out.products, generated_at: new Date().toISOString() },
    { onConflict: "business_id,kind" },
  );
  if (e2) throw new Error("no se pudo guardar el catálogo");
  console.log(`catalogo-pdf ${biz.id}/${kind}: ${out.products} productos, ${out.pages} páginas, ${Math.round(out.bytes.length / 1024)} KB`);
  return "generado";
}

async function cron(admin: SupabaseClient, origin: string | null) {
  const { data, error } = await admin.from("businesses")
    .select("id, name, catalog_token, approved_at, suspended_at, paid_until, trial_ends_at")
    .eq("kind", "boutique").order("id");
  if (error) throw new Error("no se pudo listar negocios");
  const t0 = Date.now();
  const res = { generados: 0, iguales: 0, vacios: 0, errores: 0, pendientes: 0 };
  // shortcut: recorrido secuencial; con miles de negocios habría que repartirlo en lotes.
  for (const biz of (data ?? []).filter(activo)) {
    for (const kind of KINDS) {
      if (Date.now() - t0 > CRON_BUDGET_MS) { res.pendientes++; continue; }
      try {
        const r = await sync(admin, biz, kind, origin);
        res[r === "igual" ? "iguales" : r === "generado" ? "generados" : "vacios"]++;
      } catch (e) {
        console.error(`catalogo-pdf ${biz.id}/${kind}:`, e instanceof Error ? e.message : e);
        res.errores++;
      }
    }
  }
  return res;
}

const fail = (error: string, status: number) => Response.json({ error }, { status });

Deno.serve(
  withSupabase({ auth: "none" }, async (req, ctx) => {
    if (req.method !== "POST") return Response.json({ error: "Método no permitido" }, { status: 405, headers: { allow: "POST" } });
    const b = await readJson(req, MAX_BODY);
    if (!b) return fail("La solicitud es demasiado grande", 413);
    const admin = ctx.supabaseAdmin as SupabaseClient;
    const origin = siteOrigin();
    if (!origin) console.warn("catalogo-pdf: SITE_URL falta o no es válida; los PDF salen sin QR ni enlace");

    try {
      if (b.mode === "cron") {
        if (!(await secretOk(req.headers.get("authorization")))) return fail("No autorizado", 401);
        return Response.json(await cron(admin, origin));
      }

      // El Bearer del cron no es un JWT, por eso la función corre con auth "none" y el JWT se verifica aquí.
      const { data: auth, error: authError } = await verifyAuth(req, { auth: "user" });
      if (authError || !auth) return fail("No autorizado", 401);
      const kind = KINDS.find((k) => k === b.kind);
      if (!kind) return fail("Tipo de catálogo inválido", 422);
      // Todo sale del JWT: el negocio activo y el rol se consultan como el usuario (RLS), no del cuerpo.
      const user = createContextClient({ auth: { token: auth.token, keyName: auth.keyName } });
      const [role, bid] = await Promise.all([user.rpc("member_role"), user.rpc("current_business_id")]);
      if (!bid.data || !["dueno", "encargado"].includes(role.data as string)) return fail("Solo el dueño o el encargado descargan el catálogo", 403);
      const { data: biz } = await admin.from("businesses").select("id, name, catalog_token, kind").eq("id", bid.data).maybeSingle();
      if (!biz || biz.kind !== "boutique") return fail("Solo las boutiques tienen catálogo", 403);

      await sync(admin, biz, kind, origin);
      const { data: row } = await admin.from("catalogs").select("path, products, generated_at").eq("business_id", biz.id).eq("kind", kind).maybeSingle();
      if (!row) return fail("Aún no hay productos con foto y existencias para este catálogo", 404);
      const { data: signed, error } = await admin.storage.from("catalogos").createSignedUrl(row.path, 60, { download: `catalogo-${kind}.pdf` });
      if (error || !signed) throw new Error("no se pudo firmar la URL");
      return Response.json({ url: signed.signedUrl, products: row.products, generatedAt: row.generated_at });
    } catch (e) {
      console.error("catalogo-pdf:", e instanceof Error ? e.message : e);
      return fail("No se pudo generar el catálogo, intenta de nuevo", 500);
    }
  }),
);
