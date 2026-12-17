# Fotos de platillos en su propio bucket y carta pública del restaurante

Fecha: 2026-12-09 · Tamaño: cambio chico, en dos partes.

## Intención

- **Fotos:** las fotos de los platillos son lo más importante del menú. Hoy el dueño pega una dirección `https://…` de otro sitio (`ItemEditor`, campo "Foto"). Esa foto se rompe si el otro sitio la borra, y pesa lo que pese el original. Ahora las fotos se suben y se guardan en un bucket propio.
- **Carta:** el dueño, o cualquiera a quien le pase el enlace, quiere ver solo el menú: en Instagram, en Google Maps o en un QR en la entrada. Hoy el menú solo existe por mesa (`/m/<qr_token>`), y esa página sirve para pedir.
- **Vista previa:** el dueño quiere ver su menú tal como lo ve la gente.

## Metas

1. Subir la foto desde el editor del platillo al bucket `platillos`.
2. `/carta/<token>`: un menú público por restaurante, solo para ver.
3. "Ver mi menú": abre esa carta en otra pestaña. En Configuración → Menú público van además "Copiar enlace" y "Cambiar enlace".

## Fuera de alcance

- Pedir o llamar al mesero desde la carta.
- Un nombre legible en la URL.
- Generar el QR del enlace.
- Pasar al bucket las fotos externas que ya existen.
- Una página privada de vista previa.
- Mostrar platillos agotados.

## Lo que no debe pasar (anti-metas)

- Que la carta deje hacer un pedido sin mesa.
- Que alguien suba o borre fotos de otro negocio, o que lo haga alguien que no es el dueño.
- Que el comensal descargue fotos de varios MB con sus datos móviles.

## Enfoques

- **Enlace público:**
  - **Elegido:** reusar `businesses.catalog_token`. Cada negocio ya lo tiene, la app ya lo carga (`catalogToken`) y `regenerate_catalog_token()` deja que el dueño lo cambie.
  - **Descartado:** un nombre legible (`/carta/tacos-el-guero`). Pide una columna nueva, validar que no se repita y una pantalla para editarlo, solo por la estética.
- **Vista previa:**
  - **Elegido:** un botón que abre `/carta/<token>`. Es la misma pantalla pública, sin código de pantalla nuevo.
  - **Descartado:** una página privada que lea el menú con la sesión. Sería una segunda copia de la pantalla que habría que mantener igual.
- **Formato de la foto:**
  - **Elegido:** JPEG al 85 %, con el lado mayor de 1600 px como máximo.
  - **Descartado:** WebP. Safari en iPhone no siempre codifica WebP desde un canvas.

## Diseño

### Fotos

- **Migración nueva** `supabase/migrations/20261209000100_fotos_platillos_y_carta.sql`:
  - Bucket `platillos`: público, de 2 MB como máximo y que solo acepta `image/jpeg`.
  - Políticas `select`, `insert`, `update` y `delete` en `storage.objects` para `authenticated`, con `bucket_id = 'platillos' and (select public.is_restaurant_owner()) and (storage.foldername(name))[1] = (select public.current_business_id())::text`. Siguen el patrón de `logos`: `select` hace falta para borrar.
- **Ruta del archivo:** `{business_id}/{newId()}.jpg`. Cada foto lleva un nombre nuevo, así que el navegador nunca muestra una versión vieja del caché.
- **Achicar en el navegador:** `createImageBitmap` → canvas → `toBlob("image/jpeg", 0.85)`, con el lado mayor de 1600 px como máximo. Una función pura calcula las medidas y lleva prueba. Si la imagen no se puede leer (por ejemplo, HEIC en la computadora), sale el error "No se pudo leer la imagen; usa JPG o PNG".
- **`ItemEditor`:**
  - El campo de dirección se cambia por una vista previa y los botones "Subir foto", "Cambiar" y "Quitar".
  - El archivo se sube al guardar, no al elegirlo, para que cancelar no deje archivos sueltos.
  - Si guardar falla, se borra lo que se subió.
  - Si guardar sale bien y la foto anterior estaba en `platillos`, se borra la anterior.
  - Es el mismo patrón del logo en `resto-menu.tsx`.
- **Fotos externas que ya existen:** siguen funcionando. Cuando el dueño las cambia, la nueva ya va al bucket. No se toca el check `menu_items_photo_url`. `validateItem` deja de validar una dirección escrita a mano.

### Carta pública

- **RPC `public_menu(p_token text) returns json`** (en la misma migración):
  - Devuelve la forma de `table_menu` sin `table`, `cardAtTable` ni `methods`: `{ business: { name, logoUrl, accentColor, welcome }, categories: [...] }`, solo con los platillos disponibles.
  - Filtra con `b.catalog_token = p_token and b.kind = 'restaurante'` y una membresía en prueba, activa o gracia. Si no se cumple, devuelve `null`.
  - Lleva `revoke` de public, anon y authenticated, y luego `grant execute` a anon y authenticated.
  - Después se regenera `DATABASE.sql`.
- **Ruta `src/app/carta/[token]/page.tsx`**, con un layout cuya metadata dice `robots: noindex`, igual que `/m`. Es mi decisión: el enlace lleva un token y se puede cambiar, así que un buscador guardaría enlaces muertos.
- **`isPublicPath`:** suma `/carta` y `/carta/…`.
- **Componente `PublicMenu`** en `src/components/comensal/`:
  - Lee `public_menu`.
  - El encabezado lleva logo, nombre y bienvenida. El color del negocio no se pinta, igual que en el menú de mesa (hoy `MenuApp` no usa `accentColor`).
  - Reusa `MenuList` y `Thumb` de `menu-app.tsx`, que se exportan.
  - Al tocar un platillo se abre un detalle de solo lectura: foto grande, descripción, precio y opciones con su precio extra. No hay carrito.
  - Con un token que no existe, o si el negocio no opera, sale `Unavailable` con "Este menú no está disponible".

### Vista previa y enlace

- **`/menu`:** un botón "Ver mi menú" que abre `/carta/${catalogToken}` en otra pestaña.
- **Configuración → Menú público** (`resto-menu.tsx`):
  - Muestra el enlace, con "Copiar enlace" y "Ver mi menú".
  - "Cambiar enlace" pide confirmar ("el enlace anterior dejará de funcionar"). Llama a `regenerate_catalog_token` (ya existe, `src/lib/catalogo.ts:97`) y actualiza `catalogToken` en el store.

## Seguridad

- La carta expone solo lo que ya expone `table_menu`: nada de costos, pedidos ni mesas.
- La carta no escribe nada, así que no necesita una Edge Function ni un límite por IP.
- En Storage, solo el dueño del restaurante escribe, y solo en la carpeta de su negocio.
- Las mesas usan su propio `qr_token`: cambiar el enlace de la carta no afecta sus QR.

## Pruebas

- **Vitest:**
  - Las medidas de la foto, para que nunca pase de 1600 px ni se agrande.
  - `isPublicPath("/carta/x")`.
  - `ItemEditor`: sube al guardar y borra lo subido si guardar falla (con mocks).
  - `PublicMenu`: muestra los platillos y no tiene carrito.
- **SQL en la nube de pruebas**, con `begin … rollback`:
  - `public_menu` devuelve `null` con un token de boutique, con un negocio vencido y con un token que no existe.
  - anon puede ejecutarla.
  - No salen los platillos agotados.
- **Navegador, con la cuenta QA de restaurante:**
  - Subir una foto y verla en `/m/<qr>` y en `/carta/<token>`.
  - Con la cuenta de mesero, la subida a Storage se rechaza.
- `tsc`, `eslint` y vitest completo.

## Producción

- La migración va antes de desplegar la app, porque la app nueva llama a `public_menu`.

## Lo que decide quien lo construya

- La división exacta de los componentes y los textos de la interfaz.
- Para el detalle de solo lectura: `Product` con `onAdd` opcional, o un componente chico aparte, lo que quede más limpio.
