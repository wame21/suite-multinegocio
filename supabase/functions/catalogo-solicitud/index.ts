// Recibe la solicitud (carrito) del catálogo público de una boutique. Pública: el cliente no tiene sesión.
// 1) Verifica el token de Turnstile en el servidor (secreto TURNSTILE_SECRET).
// 2) Llama place_catalog_request con service_role: ahí se validan token, renglones y teléfono, se calculan los precios y el
//    nivel de mayoreo, y se aplican los límites por IP (10 / 10 min, llave de table-order/request.ts) y por teléfono (3 / hora).
// Se despliega con verify_jwt = false: la llave publicable no es un JWT. Los errores no revelan detalles internos.
import { withSupabase } from "npm:@supabase/server@1.9.1";
import { clientKey, readJson } from "../table-order/request.ts";

const MAX_BODY = 32 * 1024; // 50 renglones de {variantKey, qty} caben de sobra
const text = (v: unknown) => (typeof v === "string" ? v : "");

// Cloudflare verifica y consume el token (un token sirve una sola vez). Sin secreto o si Cloudflare no responde, falla cerrado.
async function captchaOk(token: string): Promise<boolean | undefined> {
  const secret = Deno.env.get("TURNSTILE_SECRET");
  if (!secret) return undefined;
  try {
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body: new URLSearchParams({ secret, response: token }),
      signal: AbortSignal.timeout(5000),
    });
    return res.ok && (await res.json()).success === true;
  } catch {
    return undefined;
  }
}

Deno.serve(
  withSupabase({ auth: "none" }, async (req, ctx) => {
    if (req.method !== "POST") return Response.json({ error: "Método no permitido" }, { status: 405, headers: { allow: "POST" } });
    const b = await readJson(req, MAX_BODY);
    if (!b) return Response.json({ error: "La solicitud es demasiado grande" }, { status: 413 });

    const captcha = text(b.captcha);
    if (!captcha || captcha.length > 2048) return Response.json({ error: "Verifica que no eres un robot" }, { status: 400 });
    const ok = await captchaOk(captcha);
    if (ok === undefined) {
      console.error("Turnstile no disponible (¿falta TURNSTILE_SECRET?)");
      return Response.json({ error: "No se pudo enviar la solicitud, intenta de nuevo" }, { status: 500 });
    }
    if (!ok) return Response.json({ error: "Verifica que no eres un robot" }, { status: 400 });

    const { data, error } = await ctx.supabaseAdmin.rpc("place_catalog_request", {
      p_token: text(b.token),
      p_kind: text(b.kind),
      p_name: text(b.name),
      p_phone: text(b.phone),
      p_city: text(b.city),
      p_note: text(b.note) || null,
      p_items: b.items ?? null,
      p_key: clientKey(req),
    });
    // La RPC marca con PT4xx los errores que el cliente puede corregir (PostgREST responde ese código HTTP).
    if (error?.code?.startsWith("PT4")) return Response.json({ error: error.message }, { status: Number(error.code.slice(2)) });
    if (error) {
      console.error(error);
      return Response.json({ error: "No se pudo enviar la solicitud, intenta de nuevo" }, { status: 500 });
    }
    return Response.json(data);
  }),
);
