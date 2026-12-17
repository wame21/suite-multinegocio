# Reel de Instagram: menú digital

Reel vertical (1080×1920, 30 fps, unos 36 s) que muestra el menú digital con pantallas reales de la app.
Diseño en `docs/superpowers/specs/2026-12-09-reel-menu-digital-design.md`.

## Requisitos

- `ffmpeg` y `ffprobe` en el PATH (build portátil en `C:\Users\wilve\herramientas\bin`).
- Microsoft Edge: Playwright lo abre con `channel: "msedge"`.
- `.env.local` con `DEMO_OWNER_EMAIL` y `DEMO_OWNER_PASSWORD` (la dueña del restaurante demo "Terraza Marea").
- El `next dev` corriendo en `http://localhost:3000`.

## Regenerar

```sh
node marketing/reel-menu-digital/seed.mjs     # restaurante demo (idempotente)
node marketing/reel-menu-digital/capture.mjs  # 15 capturas en out/capturas/
node marketing/reel-menu-digital/check.mjs    # textos visibles y dentro de la zona segura
node marketing/reel-menu-digital/render.mjs   # out/reel-menu-digital.mp4 y out/portada.png
```

Para cambiar textos o tiempos edita solo `textos.js` y vuelve a correr `check.mjs` y `render.mjs`.
