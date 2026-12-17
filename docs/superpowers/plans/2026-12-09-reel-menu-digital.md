# Reel del menú digital: plan de construcción

> **Para agentes:** SUB-SKILL REQUERIDA: usa superpowers:subagent-driven-development (recomendado) o superpowers:executing-plans para ejecutar este plan tarea por tarea. Los pasos usan casillas (`- [ ]`) para llevar el avance.

**Meta:** un MP4 vertical de 1080×1920 y unos 36 s que muestre el menú digital con pantallas reales de la app y cierre con "Pide tu demo gratis".

**Arquitectura:**
- Un restaurante demo, "Terraza Marea", en la nube de pruebas. Lo siembra un script de Node con la sesión de la dueña QA.
- Playwright captura las pantallas reales en PNG.
- Una página HTML de 1080×1920 anima esas capturas con Web Animations.
- Un script de render detiene la línea de tiempo cuadro por cuadro, captura cada cuadro y ffmpeg los une en un MP4.

**Tecnología:** Node 22 con ESM (`.mjs`), `@supabase/supabase-js` y `playwright-core` 1.63 (ya instalados) con Edge del sistema (`channel: "msedge"`), ffmpeg portátil, HTML y CSS, y la CLI `./node_modules/.bin/supabase`.

**Diseño:** `docs/superpowers/specs/2026-12-09-reel-menu-digital-design.md`. Léelo antes de cada tarea: ahí están el guion, los textos exactos y las decisiones.

## Restricciones globales

- **Video:** 1080×1920, 30 fps, H.264 `yuv420p` y de 30 a 40 s, sin pista de audio.
- **Zona segura:** textos y CTA dentro de x 60–940 y y 220–1500 (px del lienzo de 1080×1920).
- **Lectura:** cada texto mide 7 palabras o menos y se ve al menos 1.5 s. Los textos son los del guion del diseño, palabra por palabra.
- **Datos:** no se ven "QA", correos, tokens ni IDs en ningún cuadro.
- **Promesas:**
  - Nada de "paga desde el celular".
  - La cocina recibe el pedido después de la caja.
  - El extra dice "caja, finanzas y reportes".
- **Ubicación:** todo el fuente va en `marketing/reel-menu-digital/`. Todo lo generado (capturas, fotos, cuadros, MP4 y portada) va en `marketing/reel-menu-digital/out/`, que no se versiona.
- **No se toca el código de la app** (`src/`, `supabase/migrations/`).
- **Nube de pruebas:** ref `orpjptxcrdajekhvmezj`. El usuario autorizó tres cosas:
  - cambiar por SQL la contraseña de `qa-dueno-1208@mailinator.com`;
  - crear ahí "Terraza Marea" con membresía activa;
  - dejar pedidos y llamadas de las capturas.

  Nada más. No se borra ni se modifica nada de "QA Restaurante" ni de "QA Boutique".
- **ffmpeg:** el usuario autorizó bajarlo portátil a `C:\Users\wilve\herramientas\bin`, que ya está en el PATH.
- **Git:** sin `git commit`, `stash`, `checkout`, `reset` ni `restore` (regla del proyecto). Los pasos de "commit" de la plantilla no aplican.
- **Credenciales:** la contraseña nueva vive solo en `.env.local` (ya ignorado por `.env*`), como `DEMO_OWNER_EMAIL` y `DEMO_OWNER_PASSWORD`. Nunca se escribe en el fuente, en la bitácora ni en el chat.
- **Servidor:** el `next dev` del usuario corre en `http://localhost:3000` desde este worktree. No se arranca otro.

## Puntos a revisar

1. **El indicador de Next en desarrollo** (la "N" abajo a la izquierda) o un error de compilación aparecen en una captura. La captura los oculta (`nextjs-portal { display: none !important }`) y la Tarea 3 revisa que no estén.
2. **Fotos o fuentes que no cargaron** al capturar o renderizar: miniaturas grises o letra de sistema. La captura espera `networkidle` y comprueba que toda `img` tenga `naturalWidth > 0`. El render espera `document.fonts.ready` y comprueba que `document.fonts.check('700 40px Syne')` dé `true`.
3. **Textos fuera de la zona segura** o encimados por la animación en algún instante intermedio, no solo a la mitad de la escena. `check.mjs` (Tarea 4) mide cada texto al inicio, a la mitad y al final de su ventana.
4. **Un cuadro en blanco** entre escenas, porque una animación quedó sin `fill: "both"`. `check.mjs` compara cada cuadro de borde de escena contra un fondo vacío.
5. **El MP4 no se reproduce en Instagram** (perfil de color o pixel format distinto). Hay una verificación con `ffprobe` en la Tarea 5.

---

### Task 1: Herramientas y carpeta

**Archivos:**
- Crear: `marketing/reel-menu-digital/README.md` (cómo regenerar: 4 comandos, uno por script)
- Modificar: `.gitignore` (agregar `/marketing/reel-menu-digital/out/`)
- Instalar: `C:\Users\wilve\herramientas\bin\ffmpeg.exe` y `ffprobe.exe`

**Interfaces:**
- Produce: `ffmpeg` y `ffprobe` en el PATH, y la carpeta `marketing/reel-menu-digital/out/` ignorada por git.

- [ ] **Paso 1:** baja el build estático "essentials" de Windows de `https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip` a una carpeta nueva del scratchpad. Revisa el SHA-256 contra el que publica la misma página (`.sha256`). Descomprime y copia solo `bin/ffmpeg.exe` y `bin/ffprobe.exe` a `C:\Users\wilve\herramientas\bin`.
- [ ] **Paso 2:** corre `ffmpeg -version` y `ffprobe -version`. Esperado: las dos imprimen la versión, con `--enable-libx264` en la configuración.
- [ ] **Paso 3:** comprueba que Edge abre con Playwright:
  `node -e "require('playwright-core').chromium.launch({channel:'msedge'}).then(b=>b.close()).then(()=>console.log('ok'))"`.
  Esperado: `ok`. Si falla, usa `channel: "chrome"`, y anota en el README cuál quedó.
- [ ] **Paso 4:** agrega la línea al `.gitignore` y crea el README. Verifica con `git check-ignore marketing/reel-menu-digital/out/x.png`: debe imprimir la ruta.

### Task 2: Restaurante demo "Terraza Marea" en la nube de pruebas

**Archivos:**
- Crear: `marketing/reel-menu-digital/seed.mjs`
- Crear: `marketing/reel-menu-digital/fotos.json`, con `[{ "platillo": "Chilaquiles", "url": "https://images.unsplash.com/photo-…?w=1600&q=85&fm=jpg", "autor": "…", "pagina": "https://unsplash.com/photos/…" }]`
- Modificar: `.env.local` (agregar `DEMO_OWNER_EMAIL` y `DEMO_OWNER_PASSWORD`)

**Interfaces:**
- Consume: `NEXT_PUBLIC_SUPABASE_URL` y `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` de `.env.local` (cárgalo con `process.loadEnvFile(".env.local")`).
- Produce:
  - `marketing/reel-menu-digital/out/demo.json` = `{ "businessId", "mesa4Token", "cartaToken", "mesas": { "Mesa 1": "<qr_token>", … } }`, que leen las Tareas 3 y 4.
  - Un negocio "Terraza Marea" (giro `restaurante`) con dueña `qa-dueno-1208`, `approved_at` puesto, `paid_until = now() + 1 año` y negocio activo de la dueña.

- [ ] **Paso 1: contraseña.** Genera una contraseña aleatoria de 20 caracteres y guárdala en `.env.local`. Luego córrela por SQL. Que no aparezca en la salida del comando: pásala desde la variable de entorno.
  `./node_modules/.bin/supabase db query --linked "update auth.users set encrypted_password = extensions.crypt('<pw>', extensions.gen_salt('bf')) where email = 'qa-dueno-1208@mailinator.com' returning id"`
  Esperado: una fila.
- [ ] **Paso 2: fotos.** Busca en Unsplash una foto por platillo (9) que se parezca al platillo real y tenga licencia Unsplash. Anótalas en `fotos.json`.
- [ ] **Paso 3: `seed.mjs`.** El script es idempotente y para en el primer error, con el mensaje de Supabase. Hace esto en orden:
  1. Inicia sesión con `DEMO_OWNER_EMAIL` y `DEMO_OWNER_PASSWORD`.
  2. Busca "Terraza Marea" en `rpc("my_businesses")`. Si no existe, llama a `rpc("create_business", { p_name: "Terraza Marea", p_kind: "restaurante", p_profile: { city: "Guadalajara, Jalisco", address: "Av. Chapultepec 215, Americana", phone: "3310000200" }, p_tables: 0 })`.
  3. Si el estado no es `activa`, corre con `execFileSync` la CLI de Supabase:
     `update businesses set approved_at = coalesce(approved_at, now()), paid_until = now() + interval '1 year' where id = '<id>' and name = 'Terraza Marea'`
  4. Llama a `rpc("set_active_business", { p_id })`.
  5. Si el negocio no tiene categorías, siembra lo siguiente; si ya tiene, se salta este paso:
     - **Menú:** 3 categorías con 3 platillos cada una, tomadas de `MENU` en `scripts/demo-seed.mjs`, con sus modificadores (copia `group`/`opt` y los grupos que usan):
       - Desayunos: Chilaquiles, Molletes y Hot cakes.
       - Café: Capuchino, Latte de vainilla y Chocolate caliente.
       - Bebidas frías: Frappé de moka, Limonada y Jugo de naranja.
     - **Mesas:** de "Mesa 1" a "Mesa 8"; de la 1 a la 5 en el área "Salón" y de la 6 a la 8 en "Terraza".
     - **Fotos:** cada una se baja de `fotos.json` a `out/fotos/`, se sube a `platillos/<businessId>/<uuid>.jpg` con `contentType: "image/jpeg"` y queda en `menu_items.photo` con `getPublicUrl`.
       - **Excepción:** los Chilaquiles se quedan sin foto, porque esa se sube a mano en el paso 5.
  6. Hace upsert de `settings.restaurant`: el valor actual más `cardAtTable: true`, `methods: ["efectivo","tarjeta","transferencia"]`, `folioPrefix: "T"`, el `welcome` de `demo-seed.mjs` y `design`:
     - `cover`: la foto de Unsplash de mesa servida, subida igual a `platillos/`;
     - `palette`: `{ background: "#fff7ed", card: "#ffffff", text: "#1c1917", accent: "#ea580c" }`, la paleta que ya se verificó legible el 2026-12-09.
  7. Escribe `out/demo.json`.
- [ ] **Paso 4: historial para las pantallas de finanzas y reportes.** Se hace solo si el negocio tiene menos de 10 pedidos.
  1. `seed.mjs` hace 12 pedidos con `functions.invoke("table-order", { body })`. El cuerpo tiene la forma de `placeTableOrder` en `src/lib/restaurant.ts:363`. Los platillos y modificadores son válidos, las mesas varían y el método es `tarjeta`.
  2. Avanza cada pedido con `rpc("set_table_order_status")` por `pagado` → `en_preparacion` → `terminado` → `entregado`.
  3. Por SQL, reparte `created_at`, `paid_at`, `preparing_at`, `ready_at` y `delivered_at` en los 7 días anteriores, conservando el orden entre las marcas, con `where business_id = '<id>'`.

  Quedan 12 pedidos, menos de los 30 por IP cada 10 min.
- [ ] **Paso 5: foto a mano (cierra la prueba pendiente).** En el navegador de Orca, con la sesión de la dueña, ve a `/menu`, edita Chilaquiles, sube `out/fotos/chilaquiles.jpg` y guarda.
  Esperado: la miniatura aparece y `menu_items.photo` empieza con `https://orpjptxcrdajekhvmezj.supabase.co/storage/v1/object/public/platillos/<businessId>/`.
- [ ] **Paso 6: verificación.** Llama a `rpc("public_menu", { p_token: cartaToken })` como anon.
  Esperado: 3 categorías, 9 platillos, todos con `photo` no nula, y `design.palette.accent === "#ea580c"`.
  Corre `node marketing/reel-menu-digital/seed.mjs` una segunda vez: no crea nada nuevo y termina sin error.

### Task 3: Capturas de la app real

**Archivos:**
- Crear: `marketing/reel-menu-digital/capture.mjs`

**Interfaces:**
- Consume: `out/demo.json` (Tarea 2) y `.env.local`.
- Produce, en `out/capturas/`:
  - **Comensal**, a 390×844 con `deviceScaleFactor: 3`:
    - `m-bienvenida.png`, `m-menu-1.png` y `m-menu-2.png` (menú arriba y desplazado);
    - `m-platillo.png` (Chilaquiles con "Salsa: Verde" elegida) y `m-carrito.png`;
    - `m-seguimiento-pagado.png` y `m-seguimiento-preparando.png`;
    - `m-llamar.png` (la llamada ya enviada).
  - **Dueña**, a 1280×800 con `deviceScaleFactor: 2`:
    - `cocina.png` (el pedido nuevo en "Nuevos" y otros 2 en "En preparación");
    - `salon.png` (Mesa 4 con la llamada activa);
    - `caja.png`, `finanzas.png` y `reportes.png`.
  - **Carta**, a 390×844 con `deviceScaleFactor: 3`: `carta.png`.

- [ ] **Paso 1: limpieza al empezar.** Corre por SQL estas dos sentencias:
  - `update table_orders set status = 'cancelado', cancelled_at = now() where business_id = '<id>' and status not in ('entregado','cancelado')`
  - `update table_calls set attended_at = now() where business_id = '<id>' and attended_at is null`

  Así la captura se puede repetir.
- [ ] **Paso 2: contexto de fondo.** Antes del pedido principal, la captura hace 2 pedidos (Mesas 1 y 6) con `table-order` y los pasa a `en_preparacion` con la sesión de la dueña.
- [ ] **Paso 3: escribe `capture.mjs`.**
  - Abre dos contextos de Edge: el comensal, sin sesión, y la dueña, que entra por `/login` con `.env.local`.
  - En cada página inyecta `nextjs-portal { display: none !important }`.
  - Antes de cada captura espera `networkidle` y que toda `img` tenga `naturalWidth > 0`. Si una imagen no cargó, el script falla.
  - Orden:
    1. El comensal abre `/m/<mesa4Token>`, captura la bienvenida y entra al menú.
    2. Arma el pedido y lo envía con el nombre "Ana" y pago con tarjeta.
    3. La dueña marca el pedido como pagado en `/caja`. El comensal captura "pagado".
    4. La dueña captura `/cocina` y luego toca "Empezar a preparar". El comensal captura "preparando".
    5. El comensal toca "Llamar al mesero" y captura.
    6. La dueña captura `/mesas-en-vivo`, `/caja`, `/finanzas` y `/reportes`.
    7. Por último se captura la carta en `/carta/<cartaToken>`.

  Usa los textos visibles de los botones como selectores (`getByRole("button", { name: … })`), no clases.
- [ ] **Paso 4:** corre `node marketing/reel-menu-digital/capture.mjs`. Esperado: los 15 PNG existen.
- [ ] **Paso 5: revisión visual.** Abre los 15 PNG con Read y revisa cuatro cosas:
  - que no salga "QA", un correo, la "N" de Next ni un error;
  - que las fotos carguen;
  - que la paleta naranja esté aplicada en las pantallas del comensal;
  - que la cocina y el salón muestren lo descrito arriba.

  Repite la captura hasta que las 15 estén bien.

### Task 4: Composición animada

**Archivos:**
- Crear: `marketing/reel-menu-digital/textos.js`, con un solo export:
  `export const ESCENAS = [{ id: "gancho", desde: 0, hasta: 3, textos: ["¿Tus meseros no se dan abasto?", "¿Y las comandas llegan mal?"] }, …]`
  Son las 9 escenas del guion, con sus tiempos y textos exactos. El CTA final lleva además `marca: "Suite de negocios"`.
- Crear: `marketing/reel-menu-digital/reel.html` (lienzo, marco del celular, escenas y animaciones)
- Crear: `marketing/reel-menu-digital/check.mjs`

**Interfaces:**
- Consume: `out/capturas/*.png` (Tarea 3) y `ESCENAS`.
- Produce: `reel.html` expone `window.reel = { duracion: number /* s */, fps: 30, ir(t: number): void, listo: Promise<void> }`.
  - `listo` se resuelve cuando cargaron las fuentes (Syne 700 y Manrope 400/700 de Google Fonts, las de la app) y todas las imágenes.
  - `ir(t)` pausa todas las animaciones de `document.getAnimations()` y les fija `currentTime = t * 1000`.
  - Con `?guias=1`, la página dibuja la zona segura.

- [ ] **Paso 1: escribe `check.mjs` antes que la página.** Abre `reel.html` con Playwright a 1080×1920 y `deviceScaleFactor: 1`, y espera `reel.listo`. Por cada escena y cada texto de `ESCENAS`, toma los instantes en que ese texto debe verse (inicio + 0.2 s, mitad y fin − 0.2 s) y en cada uno comprueba:
  - que el elemento `[data-texto="<texto>"]` es visible, con opacidad calculada mayor que 0.9;
  - que su `getBoundingClientRect()` cae dentro de x 60–940 y y 220–1500.

  Además comprueba:
  - que `reel.duracion` está entre 30 y 40;
  - que en cada borde entre escenas (t = `hasta` − 1/30) la captura de pantalla no es de un solo color. Usa `page.screenshot()` y revisa que haya más de un valor de pixel muestreando 100 puntos.

  Al final imprime `OK` o la lista de fallas.
- [ ] **Paso 2:** corre `node marketing/reel-menu-digital/check.mjs`. Esperado: falla porque `reel.html` no existe.
- [ ] **Paso 3: escribe `reel.html`.** Va como un módulo que importa `ESCENAS`. La guía visual:
  - Fondo oscuro con el naranja de la paleta como acento.
  - Celular en CSS de unos 640 px de ancho, con las capturas `m-*.png` adentro, desplazadas con `transform`. Las pantallas de la dueña van en un marco de tablet o laptop.
  - Un círculo que indica cada toque.
  - Textos en Syne 700 de unos 72 px, con fondo para que se lean sobre cualquier captura.
  - Escena 1: las comandas tachadas son una ilustración en CSS.
  - Escena 2: el QR es decorativo (cuadrícula con semilla y 3 marcos de esquina) y no se puede escanear.
  - Escena 7: el marco de "redes y Maps" es genérico y sin logos.

  Todas las animaciones usan `element.animate(..., { delay, duration, fill: "both" })` medidas desde t = 0. Nada usa `setTimeout` ni reloj real.
- [ ] **Paso 4:** corre `check.mjs` hasta que imprima `OK`.
- [ ] **Paso 5: revisión visual.** Saca capturas de `reel.html?guias=1` a la mitad de cada escena (9 PNG en `out/revision/`) y léelas con Read. Revisa la legibilidad, la ortografía y que nada importante quede tapado por las guías.

### Task 5: Render a MP4 y portada

**Archivos:**
- Crear: `marketing/reel-menu-digital/render.mjs`

**Interfaces:**
- Consume: `window.reel` (Tarea 4).
- Produce: `out/reel-menu-digital.mp4` y `out/portada.png` (el cuadro en t = 7.5 s, con el menú con fotos y el texto "Menú con fotos, con tu marca").

- [ ] **Paso 1: escribe `render.mjs`.**
  1. Abre `reel.html` a 1080×1920 con `deviceScaleFactor: 1` y espera `reel.listo`.
  2. Borra y crea `out/cuadros/`.
  3. Para cada `f` de 0 a `ceil(duracion * 30) - 1`, llama a `reel.ir(f / 30)` y guarda `page.screenshot()` en `out/cuadros/%05d.png`.
  4. Corre:
     `ffmpeg -y -framerate 30 -i out/cuadros/%05d.png -c:v libx264 -preset slow -crf 18 -pix_fmt yuv420p -color_primaries bt709 -color_trc bt709 -colorspace bt709 -movflags +faststart out/reel-menu-digital.mp4`
  5. Copia el cuadro de la portada a `out/portada.png`.
- [ ] **Paso 2:** corre `node marketing/reel-menu-digital/render.mjs`.
- [ ] **Paso 3:** verifica con
  `ffprobe -v error -select_streams v:0 -show_entries stream=codec_name,width,height,pix_fmt,r_frame_rate -show_entries format=duration -of json out/reel-menu-digital.mp4`.
  Esperado: `h264`, `1080`, `1920`, `yuv420p`, `30/1` y una duración entre 30 y 40. Sin stream de audio.
- [ ] **Paso 4: hoja de contacto.** Saca una hoja con un cuadro cada 2 s:
  `ffmpeg -y -i out/reel-menu-digital.mp4 -vf "fps=1/2,scale=270:-1,tile=6x3" -frames:v 1 out/hoja.png`.
  Léela con Read y compárala con los 9 PNG de la Tarea 4: deben coincidir.

### Task 6: Cierre

**Archivos:**
- Modificar: `CLAUDE.md` (una entrada nueva en la bitácora; quita el pendiente de la subida de fotos si el Paso 5 de la Tarea 2 pasó)
- Modificar: `docs/superpowers/specs/2026-12-09-reel-menu-digital-design.md` (Estado: hecho)

- [ ] **Paso 1:** vuelve a correr `check.mjs` (`OK`) y el `ffprobe` de la Tarea 5. Corre `git status --short` y comprueba que solo aparecen `marketing/` (sin `out/`), `.gitignore`, `CLAUDE.md` y `docs/`. `.env.local` no debe aparecer.
- [ ] **Paso 2: entrada de la bitácora.**
  - Fecha, qué y por qué.
  - Dónde está el fuente y cómo regenerar el video.
  - Que "Terraza Marea" vive en la nube de pruebas, es de `qa-dueno-1208` y su contraseña está en `.env.local`.
  - Las fotos de Unsplash, con el archivo de créditos `fotos.json`.
  - Pendiente: probar el MP4 en Instagram y, si el usuario da un enlace, poner un QR escaneable.
- [ ] **Paso 3:** entrégale al usuario la ruta completa del MP4 y de la portada, y la hoja de contacto.
