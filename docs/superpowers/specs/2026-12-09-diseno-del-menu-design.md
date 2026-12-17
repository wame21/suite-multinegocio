# Panel "Diseño del menú": marca del restaurante en mesa y carta

Fecha: 2026-12-09 · Tamaño: proyecto (SQL, paleta, portada, orden y panel). Sigue a `2026-12-09-fotos-platillos-y-carta-publica-design.md`.

## Intención

Que el menú digital se vea con la marca de cada restaurante: sus colores, una portada con su imagen y su descripción, y las categorías y platillos en el orden en que el restaurante los ofrece. Aplica a los dos lugares donde el comensal ve el menú: el menú de la mesa (`/m/<qr>`, con su seguimiento del pedido) y la carta pública (`/carta/<token>`). El dueño lo arma en un panel con una vista previa en vivo.

## Metas

1. **Portada (hero):** imagen de portada, logo, nombre y descripción de hasta 300 caracteres.
2. **Paleta completa:** fondo, tarjetas, texto y acento. Lo decidió el usuario ("B").
3. **Orden:** acomodar las categorías y, dentro de cada una, los platillos.
4. **Panel en `/menu/diseno`:** los ajustes a la izquierda y una vista previa en vivo con forma de celular a la derecha.
5. **Dónde aplica:** el diseño guardado se ve en la bienvenida y en la lista de la mesa, en el detalle, el carrito, el pago, el seguimiento del pedido y la carta.

## Fuera de alcance

- Galería de fotos.
- Una foto por categoría.
- Tipografías.
- Bloques de página (ubicación, horarios, redes).
- Arrastrar y soltar.
- Varios diseños o temas guardados.
- Programar cambios.
- Pintar la app interna del personal con la paleta del menú.

## Lo que no debe pasar (anti-metas)

- Un menú ilegible: texto que no se lee sobre el fondo o sobre las tarjetas.
- Que un valor guardado en `settings` inyecte CSS o URLs en la página pública.
- Que reordenar deje el menú a medias o mezclado con el de otro negocio.
- Que el comensal sin diseño guardado vea otra cosa que el tema actual.

## Enfoques

1. **Elegido: panel con vista previa en vivo.** La paleta se aplica como variables CSS sobre los tokens que ya usan los componentes (`--background`, `--card`, `--foreground`, `--primary`, `--gold`…). Así todas las pantallas del comensal se pintan sin tocar cada componente. La vista previa usa los mismos componentes con el borrador sin guardar.
2. **Descartado: sin vista previa** (formulario y "Ver mi menú"). Con 4 colores libres, el dueño trabajaría a ciegas.
3. **Descartado: editor sobre el menú** (clic en la portada y arrastrar). Cuesta el doble, y arrastrar falla en el celular.
4. **Colores: paleta completa (B) en vez de un color con fondo claro u oscuro (A).** Lo eligió el usuario. Para cumplir la anti-meta de legibilidad, el panel valida el contraste.

## Diseño

### Datos

- `settings.restaurant` (el que lee `getRestaurantSettings`/`patchRestaurant`) suma:
  - `design.cover`: `string | null`, la URL de la portada.
  - `design.palette`: `{ background, card, text, accent } | null`, en hex `#rrggbb`. `null` = el tema actual de la app.
- La descripción es el `welcome` que ya existe. Su tope sube de 200 a 300 en la validación y en la salida de las RPC.
- El logo sigue en `settings.profile.logoUrl`, porque es de la marca y también lo usa la app.
- La portada se sube al bucket `platillos` (solo el dueño del restaurante, en su carpeta) con `shrinkPhoto` y `uploadMenuPhoto` (`src/lib/menu-photo.ts`). Al reemplazarla o quitarla se borra la anterior con `removeMenuPhoto`, como las fotos de los platillos.

### SQL: migración `20261209000200_diseno_menu.sql`

- **Helper interno `public.menu_design(p_restaurant jsonb) returns json`** (`immutable`, sin grant a anon ni a authenticated; solo lo llaman las funciones `security definer`). Devuelve `{ cover, palette }` saneado:
  - `cover` solo si coincide con `^https://\S+$` y mide 500 caracteres o menos.
  - `palette` solo si sus 4 valores coinciden con `^#[0-9a-fA-F]{6}$`; si no, `null`.
  - Así, un valor malo escrito directo en `settings` no llega a la página.
- **`table_menu`, `public_menu` y `table_order_status`** (`create or replace`, misma firma, se conservan los grants):
  - `business.welcome` pasa a `left(…, 300)` en `table_menu` y `public_menu`.
  - Se agrega `'design', public.menu_design(cf.value)`.
  - `table_order_status` también suma `'logoUrl'`. Ya hace `left join` de `cf`; para el logo agrega el `join` de `profile`.
- **`public.set_menu_order(p_kind text, p_ids uuid[]) returns void`** (`security definer`, `assert_member()` y `is_restaurant_owner()`):
  - Con `p_kind` igual a `'categorias'` o `'platillos'`, escribe `sort = posición` en una sola sentencia sobre la tabla que toque, siempre con `business_id = current_business_id()`.
  - Si algún id no es del negocio, la RPC lanza un error y no escribe nada. Se compara el número de filas actualizadas con `array_length`, con errcode `PT404`.
  - Lleva `revoke` de public, anon y authenticated, y `grant` a authenticated.
- Al final, regenerar `DATABASE.sql`.

### Paleta: `src/lib/menu-palette.ts`

- `type Palette = { background: string; card: string; text: string; accent: string }`.
- `contrast(a, b)`: la relación WCAG entre dos hex.
- `paletteErrors(p)`: marca texto sobre fondo menor a 4.5 ("El texto no se lee sobre el fondo") y texto sobre tarjetas menor a 4.5 ("El texto no se lee sobre las tarjetas"). Con errores, el panel no deja guardar.
- `paletteVars(p): Record<string, string>`, con las variables CSS del tema:
  - **Fondo y texto:** `--background`, `--foreground`, `--card`, `--card-foreground`, `--popover`, `--popover-foreground`, `--secondary` y `--secondary-foreground`.
  - **Acento:** `--primary` = acento; `--primary-foreground` = texto oscuro o claro, el que más contraste; `--ring` = acento.
  - **Precios:** `--gold` es el acento mezclado hacia el color del texto hasta llegar a 4.5:1 sobre las tarjetas. El dueño elige su color de marca y los precios siempre se leen.
  - **Derivadas:**
    - `--muted`, `--accent`, `--border` e `--input` = el texto con transparencia baja.
    - `--muted-foreground` = el texto mezclado hacia el fondo, sin bajar de 4.5:1.
  - **Vidrio apagado:** `--backdrop` y `--glass-sheen` en `none`; `--glass-shadow` y `--glass-edge` neutros.
- `parseHex` y `onColor` salen de `src/components/app-shell.tsx` a este archivo y `app-shell` los importa. Es un movimiento sin cambio de comportamiento, con `safe-refactor`.

### Aplicar el diseño en el comensal

- **`MenuTheme({ palette })`** en `src/components/comensal/`: mientras está montado, escribe `paletteVars` en `document.documentElement`, igual que `AccentTheme`, y los quita al desmontarse. Con `palette` en `null` no hace nada.
  - Va en `document.documentElement` y no en un `div` porque así lo toman el fondo del `body` y los diálogos (por ejemplo, el de `CallWaiter`).
  - También pone `color-scheme` en `light` o `dark` según la luminosidad del fondo, para que las barras de scroll y los controles nativos combinen.
  - Las variantes `dark:` de los componentes (`button`, `input`, `badge`…) solo usan tokens que deriva la paleta (`--input`, `--muted`, `--destructive`), así que una paleta clara con la clase `.dark` en el `html` se sigue leyendo bien. Revisado el 2026-12-09.
- **`MenuHero({ business, design })`:**
  - Arriba, la portada (16:9, `object-cover`, sin `lazy` porque es lo primero que se ve).
  - Encima de su borde, el logo con `Mark`. Después, el nombre y la descripción.
  - Sin portada, queda el logo, el nombre y la descripción, como hoy.
- **Quién lo usa:**
  - `MenuApp`: `MenuTheme` en todas sus vistas y `MenuHero` en la bienvenida, en lugar del bloque actual de logo, nombre y bienvenida.
  - `PublicMenu`: `MenuTheme`, y `MenuHero` arriba de la lista. `MenuList` suma un prop `intro?: ReactNode` que va antes del buscador.
  - `OrderTracker`: `MenuTheme` con el `design` de `table_order_status`.
- **Tipos:** `TableMenu` y `PublicOrderStatus` suman `design: { cover: string | null; palette: Palette | null }` en el nivel superior del JSON (como `categories`), no dentro de `business`. `PublicOrderStatus` suma también `logoUrl`.

### Panel `/menu/diseno`

- **Acceso:** solo el dueño, igual que `/menu` (`OWNER` y `RESTO_ONLY` en `src/lib/access.ts`). `pathMatches` ya cubre las subrutas, así que `/menu/diseno` hereda el permiso sin cambiar nada. Se entra con un botón "Diseño del menú" en `/menu`, junto a "Ver mi menú".
- **Diseño de la pantalla:** dos columnas desde `lg`. En el celular, la vista previa va arriba, plegable.
- **Ajustes (izquierda):**
  - **Marca:** logo, que se mueve desde Configuración y usa el mismo código de subida al bucket `logos`.
  - **Portada:** imagen ("Subir", "Cambiar" y "Quitar") y descripción con contador /300.
  - **Colores:** 4 selectores (`input type="color"` y el hex al lado). Hay un botón "Usar el tema de la app", que pone la paleta en `null`, y una paleta inicial sugerida: si hay `accentColor`, sale de ahí sobre fondo claro. Los avisos de contraste van debajo, en vivo.
  - **Orden:** las categorías con botones ↑ y ↓. Al abrir una categoría se ven sus platillos con ↑ y ↓. Cada movimiento se guarda en el momento con `set_menu_order` (como el interruptor de disponible en `/menu`); si falla, se recarga el menú y sale un toast.
  - **Enlace:** la carta, con "Copiar", "Ver mi menú" y "Cambiar enlace", que se mueve desde Configuración.
- **Guardar:** la portada, la descripción y la paleta se guardan juntas con "Guardar", con el patrón de `SaveBar` que avisa si hay cambios. Los cambios no se publican hasta guardar, así que el dueño puede probar colores. El orden se publica en cada movimiento.
- **Vista previa (derecha, fija):**
  - Un marco de 390 px que pinta `MenuHero` y `MenuList readOnly` con el borrador y con los platillos y categorías reales de `listMenu()` (solo los disponibles, como los ve el comensal).
  - Las variables de la paleta van como `style` en el `div` del marco, no en `document`, para no pintar el panel.
  - Tocar un platillo en la vista previa no hace nada.
- **Configuración → Menú público:** se queda con el "Color de la app" (`profile.accentColor`, que pinta la app interna) y un botón "Abrir el diseño del menú". La bienvenida, el logo y el enlace se mudan al panel.

## Seguridad

- Las RPC públicas solo entregan `cover` y `palette` saneados por `menu_design()`. React aplica los valores como propiedades CSS, y la CSP sigue limitando `img-src`.
- `set_menu_order` solo la ejecuta el dueño del restaurante y solo sobre filas de su negocio, todo en una sentencia.
- La portada usa el bucket `platillos` con las políticas que ya existen.

## Pruebas

- **`menu-palette.test.ts`:**
  - El contraste de pares conocidos: negro sobre blanco = 21.
  - `paletteErrors` acepta una paleta legible y rechaza el gris sobre gris.
  - El `--gold` derivado siempre llega a 4.5 sobre las tarjetas, aunque el acento sea amarillo sobre blanco.
  - `--primary-foreground` legible.
  - `--muted-foreground` sin bajar de 4.5.
- **`MenuTheme`:** escribe las variables y las quita al desmontar; con `null` no toca nada.
- **`MenuHero`:** con portada y sin portada.
- **`MenuApp`/`PublicMenu`:** usan el `design` que llega.
- **Panel:**
  - Con contraste malo, "Guardar" queda desactivado y sale el aviso.
  - Mover una categoría llama a `set_menu_order` con los ids en el nuevo orden.
  - La vista previa refleja el borrador sin guardar.
- **SQL en la nube de pruebas** (`begin … rollback`):
  - `menu_design` descarta un hex inválido y una portada que no es https.
  - Las 3 RPC devuelven `design`.
  - `set_menu_order` reordena; rechaza ids de otro negocio sin escribir nada; rechaza al mesero; anon no la ejecuta.
- **Navegador:** con la dueña QA, armar un diseño y verlo en `/m`, en `/carta` y en el seguimiento de un pedido. Hace falta resolver antes la contraseña de la cuenta QA.

## Producción

- La migración va antes de desplegar la app. Las RPC nuevas devuelven `design` y la app vieja lo ignora, así que se puede aplicar antes sin romper nada.

## Decisiones que tomé (corrígelas si no van)

- La descripción reemplaza a la bienvenida, que pasa de 200 a 300 caracteres.
- La portada va en el bucket `platillos`.
- El contraste mínimo es 4.5:1 y bloquea el guardado. El acento no bloquea, porque los precios usan una versión ajustada para leerse.
- El orden se guarda en cada movimiento; la apariencia, con "Guardar".
- El logo y el enlace se mudan al panel. El color de la app se queda en Configuración.
- Con la paleta en `null` se ve el tema actual, oscuro por defecto.

## Lo que decide quien lo construya

- El mapeo exacto de las variables derivadas: porcentajes de transparencia y pasos de mezcla.
- La división de los componentes del panel.
- Los textos de la interfaz.
