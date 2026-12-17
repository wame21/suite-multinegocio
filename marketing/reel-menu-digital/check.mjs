// Prueba del reel: cada texto se lee (7 palabras o menos, 1.5 s o más), se ve entero en su ventana y cae en la zona
// segura de Instagram; ningún instante queda sin escena visible. Uso: node marketing/reel-menu-digital/check.mjs
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { chromium } from "playwright-core";

const SAFE = { left: 60, right: 940, top: 220, bottom: 1500 };
const browser = await chromium.launch({ channel: "msedge" });
const page = await browser.newPage({ viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1 });
await page.goto(pathToFileURL(resolve("marketing/reel-menu-digital/reel.html")).href);
await page.evaluate(() => window.reel.listo);

const fails = [];
const { duracion, escenas } = await page.evaluate(() => ({ duracion: window.reel.duracion, escenas: window.ESCENAS }));
if (!(duracion >= 30 && duracion <= 40)) fails.push(`duración ${duracion} s fuera de 30–40`);

// Opacidad efectiva: la del elemento por la de todos sus ancestros.
const measure = (t, texto) => page.evaluate(([t, texto]) => {
  window.reel.ir(t);
  const el = document.querySelector(`[data-texto="${CSS.escape(texto)}"]`);
  if (!el) return null;
  let o = 1;
  for (let n = el; n instanceof Element; n = n.parentElement) o *= Number(getComputedStyle(n).opacity);
  const r = el.getBoundingClientRect();
  return { o, left: r.left, right: r.right, top: r.top, bottom: r.bottom };
}, [t, texto]);
const visibleScene = (t) => page.evaluate((t) => {
  window.reel.ir(t);
  return Math.max(...[...document.querySelectorAll("[data-escena]")].map((s) => Number(getComputedStyle(s).opacity)));
}, t);

for (const e of escenas) {
  for (const { texto, desde, hasta } of e.textos) {
    if (texto.split(/\s+/).length > 7) fails.push(`"${texto}": más de 7 palabras`);
    if (hasta - desde < 1.5) fails.push(`"${texto}": se ve ${(hasta - desde).toFixed(2)} s (< 1.5)`);
    for (const t of [desde + 0.3, (desde + hasta) / 2, hasta - 0.2]) {
      const m = await measure(t, texto);
      if (!m) { fails.push(`"${texto}": no existe [data-texto]`); break; }
      if (m.o < 0.9) fails.push(`"${texto}" @${t.toFixed(2)}s: opacidad ${m.o.toFixed(2)}`);
      if (m.left < SAFE.left || m.right > SAFE.right || m.top < SAFE.top || m.bottom > SAFE.bottom) {
        fails.push(`"${texto}" @${t.toFixed(2)}s: fuera de la zona segura (${[m.left, m.top, m.right, m.bottom].map(Math.round).join(", ")})`);
      }
    }
  }
  for (const t of [e.desde + 1 / 30, e.hasta - 1 / 30]) {
    const o = await visibleScene(t);
    if (o < 0.5) fails.push(`@${t.toFixed(2)}s: ninguna escena visible (máx. ${o.toFixed(2)})`);
  }
}
await browser.close();
console.log(fails.length ? `FALLA (${fails.length})\n${fails.join("\n")}` : "OK");
process.exit(fails.length ? 1 : 0);
