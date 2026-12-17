// Render del reel: congela reel.html en cada cuadro (30 fps), lo captura y ffmpeg arma el MP4 que pide Instagram
// (H.264, yuv420p, BT.709, sin audio). Uso: node marketing/reel-menu-digital/render.mjs
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

const OUT = "marketing/reel-menu-digital/out";
const FRAMES = `${OUT}/cuadros`;
const PORTADA_T = 8.3; // el menú con fotos bajo "Menú con fotos, con tu marca"

rmSync(FRAMES, { recursive: true, force: true });
mkdirSync(FRAMES, { recursive: true });
const browser = await chromium.launch({ channel: "msedge" });
const page = await browser.newPage({ viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1 });
await page.goto(pathToFileURL(resolve("marketing/reel-menu-digital/reel.html")).href);
await page.evaluate(() => window.reel.listo);
const { duracion, fps } = await page.evaluate(() => ({ duracion: window.reel.duracion, fps: window.reel.fps }));
const total = Math.ceil(duracion * fps);
const name = (f) => `${FRAMES}/${String(f).padStart(5, "0")}.png`;
for (let f = 0; f < total; f++) {
  await page.evaluate((t) => window.reel.ir(t), f / fps);
  await page.screenshot({ path: name(f) });
  if (f % 150 === 0) console.log(`cuadro ${f}/${total}`);
}
await browser.close();

execFileSync("ffmpeg", ["-v", "error", "-y", "-framerate", String(fps), "-i", `${FRAMES}/%05d.png`,
  "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-pix_fmt", "yuv420p",
  "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
  "-movflags", "+faststart", `${OUT}/reel-menu-digital.mp4`], { stdio: "inherit" });
copyFileSync(name(Math.round(PORTADA_T * fps)), `${OUT}/portada.png`);
console.log(`listo: ${OUT}/reel-menu-digital.mp4 (${total} cuadros) y ${OUT}/portada.png`);
