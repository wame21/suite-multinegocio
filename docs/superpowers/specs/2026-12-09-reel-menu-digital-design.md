# Reel de Instagram: menú digital para restaurantes

Fecha: 2026-12-09. Estado: diseño, pendiente de aprobación.

## Intención

Un reel vertical para Instagram que haga que **dueños de restaurante pidan una demo**. Es material de venta, no una función de la app.

El valor del video es el menú digital:

- **Para el comensal:** pide desde su mesa con un menú con fotos y con la marca del restaurante, sigue su pedido y llama al mesero sin levantar la mano.
- **Para el restaurante:** el pedido llega directo a la cocina sin que nadie lo reescriba, y el mesero deja de ser el cuello de botella.

El ERP (caja, reportes, inventario) aparece solo como un extra, en una escena corta.

**El dolor que abre el video**, en palabras del usuario: *meseros saturados y errores al tomar las comandas*. Los primeros 2 a 3 segundos deciden si el dueño se queda; el gancho nombra ese dolor.

## Metas

- Un MP4 de 1080×1920 (9:16), H.264 `yuv420p`, 30 fps y de 30 a 40 s, listo para subir como reel.
- Se entiende sin sonido: cada idea lleva un texto grande en pantalla, de 7 palabras o menos, visible al menos 1.5 s.
- Las pantallas son de la app real, con un restaurante demo que se vea bien (platillos con nombre, precio y foto, y una paleta de marca).
- El código fuente se queda para cambiar textos y volver a renderizar sin rehacer nada. Los textos viven en un solo lugar.
- Una imagen PNG de portada para el reel, tomada de un cuadro del video.

## Fuera de alcance

- Tomas con personas reales, voz en off y música integrada. La música la pone el usuario al subir el reel, con el audio de Instagram, que ya tiene licencia.
- Versión horizontal, variantes para anuncios y otros idiomas.
- Cambios al código de la app. Si una pantalla no se ve bien para el video, se arregla el dato demo, no la app.

## Lo que haría fallar el video aunque funcione

- Que parezca una plantilla genérica de stock en vez de la app real.
- Textos ilegibles: demasiado chicos, demasiado rápidos o tapados por la interfaz de Instagram.
- Datos de prueba a la vista: "QA", correos `@mailinator.com`, tokens o IDs.
- Prometer lo que la app no hace. Por ejemplo, **no** decir "paga desde el celular": el pago en mesa (`cardAtTable`) es con terminal, no en línea. Cada texto debe corresponder a algo que se ve en la app.
- Que el ERP le robe protagonismo al menú: le toca una escena de 3 s o menos.

## Restricciones

- **Zona segura de Instagram:** Instagram tapa la franja de arriba (unos 220 px), la de abajo (unos 420 px, con el texto del post y los botones) y una columna a la derecha (unos 140 px, con los íconos). Los textos y el CTA van dentro de x 60–940 y y 220–1500.
- **Sin ffmpeg en la máquina.** Se baja un ffmpeg estático y portátil a `C:\Users\wilve\herramientas\bin`, que ya está en el PATH. Hace falta el permiso del usuario antes de bajar el ejecutable.
- **Datos demo.** `scripts/demo-seed.mjs` ya define un restaurante completo, "Terraza Marea", con menú, modificadores, mesas y personal. Pero solo corre contra Supabase local, y aquí no hay Docker. En la nube de pruebas (`orpjptxcrdajekhvmezj`) no se puede leer la llave `service_role`.
- **Sesión de dueño.** Las pantallas de cocina, el plano en vivo y la caja piden una sesión de dueño. La contraseña de `qa-dueno-1208` se perdió.
- **Lo que existe en la app y se puede mostrar:**
  - Comensal: `/m/<token>` (bienvenida con portada, menú con fotos, detalle con modificadores, carrito, envío, seguimiento y llamar al mesero) y la carta pública `/carta/<token>`.
  - Restaurante: `/cocina` (pedidos por estación, en vivo), `/mesas-en-vivo` (plano con llamadas), `/caja`, `/menu/diseno` y `/reportes`.
  - Estados del pedido en `STATUS_NAME` (`src/components/restaurante/orders.ts`).
- **Git:** no se hace commit sin que el usuario lo pida. Los binarios de salida (MP4, PNG y cuadros) no se versionan.

## Enfoques considerados

- **A. Reel animado completo, hecho aquí (ELEGIDO por el usuario).** Composición HTML a 1080×1920 con capturas reales de la app dentro de un celular animado; se renderiza cuadro por cuadro y se arma el MP4 con ffmpeg. Deja un video terminado sin depender de una filmación. Costo: no salen personas reales y hace falta ffmpeg.
- **B. Guion más grabaciones de pantalla; el usuario filma y edita en CapCut.** Se ve más auténtico, pero casi todo el trabajo queda del lado del usuario.
- **C. Mezcla:** A con huecos para 3 o 4 tomas reales que el usuario pega. Queda abierta para después: la estructura de escenas de A permite insertar tomas reales sin rehacer nada.

## Guion (unos 36 s)

| # | Tiempo | Imagen | Texto en pantalla |
|---|---|---|---|
| 1 | 0–3 s | Comandas de papel apiladas, con tachones; un mesero con 5 mesas levantando la mano (ilustración simple en CSS, sin fotos de stock). | "¿Tus meseros no se dan abasto?" → "¿Y las comandas llegan mal?" |
| 2 | 3–6 s | Un celular escanea el QR de la mesa (tarjeta de mesa con el QR real de `qr.tsx`). | "Que tu cliente pida desde la mesa" |
| 3 | 6–13 s | La bienvenida con portada; se desplaza el menú con fotos; se toca un platillo; se elige un modificador ("Salsa: Verde"); se agrega y se envía. | "Menú con fotos, con tu marca" → "Elige, personaliza y envía" |
| 4 | 13–16 s | El seguimiento: el pedido pasa de "Pago confirmado" a "Estamos preparando tu pedido". | "Sigue su pedido en vivo" |
| 5 | 16–21 s | La caja confirma el pago y el pedido aparece al instante en la pantalla de cocina, en "Nuevos". | "Llega a caja y cocina al instante" → "Sin reescribir. Sin errores." |
| 6 | 21–25 s | El comensal toca "Llamar al mesero" y la mesa se ilumina en el plano en vivo. | "Tus meseros atienden, no toman órdenes" |
| 7 | 25–28 s | La carta pública dentro de un perfil de Instagram o una ficha de Maps (marco simple). | "Tu menú también en redes y Maps" |
| 8 | 28–31 s | Un montaje rápido de caja, finanzas y reportes. | "Y además: caja, finanzas y reportes" |
| 9 | 31–36 s | La marca y el CTA, fijos para que alcancen a leerse. | "Pide tu demo gratis" + "Escríbenos DEMO por mensaje" |

Los tiempos son una guía: el que construye puede moverlos ±1 s por escena para respetar la lectura mínima de 1.5 s por texto.

## Cómo se construye (decidido)

1. **Restaurante demo en la nube de pruebas.** Es un negocio nuevo y separado de "QA Restaurante", para no ensuciar los datos que usa la verificación. Toma nombre, menú, modificadores y mesas de `scripts/demo-seed.mjs` (Terraza Marea), con una paleta de marca en `settings.restaurant.design` y una portada. Se crea con SQL (`supabase db query --linked`) porque no hay llave de servicio. Escribe datos permanentes en la nube de pruebas: **hace falta el OK del usuario**.
2. **Fotos de platillos de Unsplash** (licencia libre para uso comercial, sin atribución obligatoria), subidas al bucket `platillos` (ver "Respuestas a la revisión"). El usuario puede cambiarlas por fotos propias.
3. **Capturas con Playwright** (`playwright-core`, ya instalado), usando Edge o Chrome del sistema.
   - Pantallas del comensal en una vista de celular de 390×844 a escala 3x.
   - Cocina, plano y caja en una vista de tablet o laptop.
   - Se capturan estados fijos (antes y después de cada toque). La animación los une, en vez de grabar video del navegador.
4. **Composición:** una página HTML de 1080×1920 con las escenas, un marco de celular en CSS, indicadores de toque y transiciones. La línea de tiempo usa CSS y Web Animations.
5. **Render determinista:** un script de Node abre la página con Playwright. Por cada cuadro detiene todas las animaciones (`document.getAnimations()`), fija `currentTime = cuadro / 30 s` y toma la captura. Luego ffmpeg arma el MP4 (`libx264`, `yuv420p`, CRF de unos 18, `+faststart`), sin pista de audio.
6. **Tipografía y color:** las fuentes y tokens de la app (`globals.css`), para que el reel y el producto se vean como lo mismo.
7. **Ubicación:**
   - El fuente va en `marketing/reel-menu-digital/` dentro del repo: la página de la composición, el script de captura, el script de render y los textos en un solo archivo.
   - La salida va en `marketing/reel-menu-digital/out/` y se agrega a `.gitignore`.

## Decisiones del usuario

- Formato: reel vertical para Instagram.
- Objetivo: que los dueños pidan una demo.
- Gancho: meseros saturados y errores al tomar comandas.
- Enfoque A: reel animado completo, hecho aquí.
- El ERP solo como extra.

## Decisiones mías (el usuario puede corregirlas)

- La duración de unos 36 s y las 9 escenas del guion.
- Los textos en pantalla, palabra por palabra.
- Sin música ni voz; el usuario pone el audio en Instagram.
- El restaurante demo es Terraza Marea, en un negocio aparte del de QA.
- Las fotos son de Unsplash.
- La marca del cierre es "Suite de negocios" (`SuiteLockup`), porque `APP_NAME` dice "Boutique ERP" y no sirve para un restaurante.
- El CTA es "Escríbenos DEMO por mensaje", sin número ni enlace.
- La portada PNG.
- La carpeta `marketing/`.

## Respuestas a la revisión (decisiones mías)

- **Escenas 5 y 8 (corregidas al planear):**
  - La cocina solo muestra pedidos pagados ("Nuevos" = `pagado`), así que el pedido pasa por la caja. El texto ya no dice "directo a cocina".
  - El restaurante no tiene inventario. El extra dice "caja, finanzas y reportes", que sí están en el menú del dueño (`src/lib/access.ts`).
- **Escena 4:** no existe un estado "recibido". El seguimiento del comensal pasa de "Pago confirmado" (`pagado`) a "Estamos preparando tu pedido" (`en_preparacion`), que son los textos reales de `order-tracker.tsx`. Para capturarlo, la caja marca el pedido como pagado y la cocina lo inicia. El texto del reel, "Sigue su pedido en vivo", no nombra estados.
- **El QR del reel no apunta a `localhost` ni a la nube de pruebas,** porque alguien lo escanearía desde Instagram. Lleva el enlace de contacto del usuario si lo da; si no, es un patrón decorativo que no se puede escanear.
- **Fotos:**
  - Se bajan de Unsplash a `marketing/reel-menu-digital/out/fotos/`, que no se versiona.
  - El script de datos las sube con la sesión de la dueña al bucket `platillos`, con la misma política de Storage que usa la app. No se enlazan como URL externa, así que no se rompen si Unsplash cambia.
  - La foto del platillo estrella se sube a mano desde el editor de platillos, en el navegador. Con eso se cierra la prueba pendiente de subida de fotos.
- **Escena 7:** el marco de "redes y Maps" es genérico y estilizado, **sin logos ni marcas** de Instagram ni de Google.
- **CTA:** sin número ni cuenta, porque Instagram ya muestra la cuenta que publica.
- **Menú demo recortado:** 3 categorías y entre 8 y 10 platillos del menú de `demo-seed.mjs`, todos con foto. Las mesas suficientes para que el plano se vea lleno, unas 8.
- **Captura repetible:** antes de capturar, un paso SQL cancela los pedidos y cierra las llamadas que dejó la captura anterior en el restaurante demo. Cada corrida deja pocos pedidos, así que no cruza el tope por IP de `table-order`.

## Lo que queda al constructor

- La forma de crear la sesión de dueño del restaurante demo (ver "Restricciones"), con el permiso del usuario si toca cuentas existentes.
- Qué fotos exactas de Unsplash usar, siempre que correspondan al platillo.
- Las transiciones, los easings y el diseño de las ilustraciones del gancho y del marco del celular.
- Ajustes finos de tiempos dentro de la regla de lectura.
- La revisión final: ver el MP4 completo cuadro a cuadro en las escenas clave. Se revisan la zona segura, la ortografía y que no se vean datos de prueba.
