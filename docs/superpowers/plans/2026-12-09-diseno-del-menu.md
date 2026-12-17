# Panel "Diseño del menú": plan de implementación

> **Para agentes:** SUB-SKILL REQUERIDA: usa superpowers:subagent-driven-development (recomendada) o superpowers:executing-plans para implementar este plan tarea por tarea. Los pasos usan casillas (`- [ ]`) para llevar el avance.

**Meta:** que el menú de la mesa y la carta tomen la marca del restaurante (portada, descripción, paleta de 4 colores y orden), que el dueño arma en `/menu/diseno` con una vista previa en vivo.

**Arquitectura:**
- **SQL:** el diseño vive en `settings.restaurant.design`. Las RPC públicas lo devuelven saneado por un helper SQL.
- **Paleta:** se convierte en variables CSS sobre los tokens del tema. En el comensal se escriben en `<html>`; en la vista previa, en un `div`.
- **Orden:** se guarda con la RPC `set_menu_order`, en una sola sentencia.

**Tecnología:** Next 16.4.5 (App Router), Supabase (RPC y RLS), Tailwind v4 (`@theme inline`), Vitest con Testing Library.

**Diseño:** `docs/superpowers/specs/2026-12-09-diseno-del-menu-design.md`

## Restricciones globales

- Comentarios en español, de una línea, que explican el porqué. Un límite conocido lleva `// shortcut: <límite>, <cuándo mejorar>`.
- Toda función SQL nueva lleva `revoke execute … from public, anon, authenticated` y después su `grant` explícito, o ninguno si es interna. Un error que el usuario puede corregir lleva errcode `PT4xx`.
- Después de la migración se regenera `DATABASE.sql` (`sh scripts/database-sql.sh`) y se revisa `git diff --stat`.
- Binarios locales: `./node_modules/.bin/vitest run`, `./node_modules/.bin/tsc --noEmit` y `./node_modules/.bin/eslint <archivos>`.
- Prohibido `git commit`, `stash`, `checkout`, `reset` y `restore` sin que el usuario lo pida. No reviertas cambios ajenos sin commit.
- **Valores fijos:**
  - Descripción de 300 caracteres como máximo.
  - Contraste mínimo de 4.5:1 para el texto sobre el fondo y sobre las tarjetas.
  - Hex `#rrggbb`.
  - La portada va en el bucket `platillos`.
- **Textos de error:**
  - `El texto no se lee sobre el fondo`
  - `El texto no se lee sobre las tarjetas`
  - `La descripción admite hasta 300 caracteres`
- **Forma del diseño:** `design = { cover: string | null, palette: { background, card, text, accent } | null }`. Va en el nivel superior del JSON de `table_menu`, `public_menu` y `table_order_status`, no dentro de `business`.

## Puntos que revisar

1. **Paleta guardada con un valor inválido** (por ejemplo, escrita a mano en `settings`): el comensal ve el tema normal, no CSS roto. Pruebas en las tareas 1 (SQL) y 3 (`MenuTheme` con `null`).
2. **Acento amarillo sobre fondo blanco:** los precios siguen legibles, porque `--gold` llega a 4.5. Prueba en la tarea 2.
3. **Reordenar con un id de otro negocio o repetido:** no se escribe nada. SQL en la tarea 1.
4. **Salir de la carta hacia la app** (el dueño abre "Ver mi menú" y vuelve): la paleta no se queda pegada en la app. Prueba de desmontaje en la tarea 3.
5. **Categoría sin platillos disponibles en la vista previa:** no rompe la vista previa. Prueba en la tarea 4.

---

### Task 1: migración `20261209000200_diseno_menu.sql`

**Archivos:**
- Crear: `supabase/migrations/20261209000200_diseno_menu.sql`
- Regenerar: `supabase/DATABASE.sql`

**Interfaces:**
- Produce:
  - `public.menu_design(p jsonb) returns json`, que da `{ cover, palette }` saneado (interna, sin grant).
  - `table_menu`, `public_menu` y `table_order_status` con la llave nueva `design`. `table_order_status` suma `logoUrl`.
  - `public.set_menu_order(p_kind text, p_ids uuid[]) returns void`, con `p_kind` igual a `'categorias'` o `'platillos'`.

- [ ] **Paso 1: escribir la migración.**
  - **`menu_design`:** `language sql immutable`. Recibe `cf.value`, que puede ser null, y lee `design.cover` y `design.palette.{background,card,text,accent}`.
    - `cover` solo si coincide con `^https://\S+$` y mide 500 caracteres o menos.
    - `palette` es un `json_build_object` con las 4 llaves, solo si las 4 coinciden con `^#[0-9a-fA-F]{6}$`; si no, `null`.
    - Lleva `revoke execute … from public, anon, authenticated` y ningún grant.
  - **`table_menu` y `public_menu`:** `create or replace`, copiando los cuerpos de `20261102000300_menu_mensaje.sql` y de `20261209000100_fotos_platillos_y_carta.sql`. `left(…, 200)` pasa a `left(…, 300)` y se agrega `'design', public.menu_design(cf.value)`.
  - **`table_order_status`:** `create or replace` del cuerpo en `20261102000200_restaurante.sql:333`. Agrega `left join public.settings pr … key = 'profile'`, `'logoUrl', pr.value ->> 'logoUrl'` y `'design', public.menu_design(cf.value)`.
  - **`set_menu_order`:**
    - `plpgsql security definer set search_path = public`.
    - Arranca con `perform public.assert_member();`. Si no es `is_restaurant_owner()`, lanza `raise exception 'Solo el dueño acomoda el menú' using errcode = 'PT403'`.
    - Actualiza `update … set sort = o.n from unnest(p_ids) with ordinality o(id, n) where t.id = o.id and t.business_id = public.current_business_id()` sobre `menu_categories` o `menu_items`. Con otro `p_kind`, error `PT422`.
    - `get diagnostics v_n = row_count`. Si es distinto de `coalesce(array_length(p_ids, 1), 0)`, lanza `raise exception 'Hay elementos que no son de este negocio' using errcode = 'PT404'`, y el error revierte el update.
    - `revoke` de public, anon y authenticated, y `grant execute … to authenticated`.
- [ ] **Paso 2: regenerar el SQL.** `sh scripts/database-sql.sh` y `git diff --stat supabase/DATABASE.sql`. Esperado: solo se agrega la migración.
- [ ] **Paso 3: aplicarla.** `./node_modules/.bin/supabase migration list --linked`, después `db push --linked --dry-run`, que debe mostrar solo `20261209000200`, y al final `db push --linked`.
- [ ] **Paso 4: probar en SQL**, con `supabase db query --linked "begin; …; rollback;"`:
  - Con `restaurant.design.palette` válida guardada en la transacción, `public_menu(<token QA Restaurante>)->'design'->'palette'->>'accent'` devuelve el hex.
  - Con `accent = 'red;x'`, `palette` es `null`. Con `cover = 'javascript:x'`, `cover` es `null`.
  - `table_menu(<qr>)` y `table_order_status(<tracking del pedido A-1>)` traen `design`; el segundo, también `logoUrl`.
  - Con la dueña QA, el restaurante activo y los claims puestos (como en la verificación de Storage de la entrada anterior), `set_menu_order('categorias', array[<ids al revés>])` cambia `sort`.
  - Con un id de la boutique, sale `PT404` y nada cambia. El mesero simulado recibe `PT403`. `set local role anon` recibe `permission denied`.

### Task 2: paleta (`src/lib/menu-palette.ts`)

**Archivos:**
- Crear: `src/lib/menu-palette.ts` y `src/lib/menu-palette.test.ts`
- Modificar: `src/components/app-shell.tsx`, para quitar `parseHex`, `toHex` y `onColor` (hoy en las líneas 47-63) e importarlos (`safe-refactor`: mismo comportamiento).

**Interfaces:**
- Produce:
  - `type Palette = { background: string; card: string; text: string; accent: string }`
  - `parseHex(hex: string): [number, number, number]`, `toHex(rgb: number[]): string` y `onColor(rgb: number[]): string`, movidos sin cambios.
  - `contrast(a: string, b: string): number`
  - `paletteErrors(p: Palette): string[]`
  - `paletteVars(p: Palette): Record<string, string>`
  - `suggestPalette(accent: string | null): Palette`, que da `{ background: "#ffffff", card: "#f5f5f4", text: "#1c1917", accent: accent ?? "#b8892b" }`.

- [ ] **Paso 1: escribir las pruebas que fallan.**
  - `contrast("#000000", "#ffffff")` da `21`, con `toBeCloseTo(21, 1)`, y `contrast("#777777", "#777777")` da `1`.
  - `paletteErrors(suggestPalette(null))` da `[]`.
  - `paletteErrors({ ...suggestPalette(null), text: "#999999", background: "#888888" })` contiene `"El texto no se lee sobre el fondo"`.
  - Una paleta con la tarjeta igual al texto contiene `"El texto no se lee sobre las tarjetas"`.
  - Con `vars = paletteVars({ ...suggestPalette("#ffd400") })` (amarillo sobre blanco):
    - `contrast(vars["--gold"], "#f5f5f4") >= 4.5`.
    - `contrast(vars["--primary-foreground"], "#ffd400") >= 4.5`.
    - `contrast(vars["--muted-foreground"], "#ffffff") >= 4.5`.
    - `vars["--background"] === "#ffffff"` y `vars["--backdrop"] === "none"`.
  - Con una paleta oscura (`{ background: "#111111", card: "#1c1c1c", text: "#f5f5f5", accent: "#e11d48" }`), las mismas tres desigualdades.
- [ ] **Paso 2: verlas fallar.** `./node_modules/.bin/vitest run src/lib/menu-palette.test.ts` → FAIL, porque el módulo no existe.
- [ ] **Paso 3: implementar.**
  - `contrast` usa la luminancia WCAG (la misma fórmula de `onColor`).
  - `--gold` mezcla el acento hacia el texto en pasos de 10 % hasta llegar a 4.5 contra la tarjeta. `--muted-foreground` mezcla el texto hacia el fondo, como máximo 35 %, sin bajar de 4.5.
  - Las variables derivadas (`--muted`, `--accent`, `--border`, `--input`, `--glass-edge`) usan `rgb(r g b / N%)` del texto.
  - El resto del mapeo está en el diseño, en "Paleta".
  - `app-shell` importa `parseHex`, `toHex` y `onColor` de aquí.
- [ ] **Paso 4: verlas pasar.** `./node_modules/.bin/vitest run src/lib/menu-palette.test.ts src/components/app-shell.test.ts` → PASS, y `tsc` limpio.

### Task 3: el comensal con la marca (tema, portada y tipos)

**Archivos:**
- Modificar:
  - `src/lib/restaurant.ts`:
    - `export interface MenuDesign { cover: string | null; palette: Palette | null }`.
    - `RestaurantSettings.design?: MenuDesign`.
    - `TableMenu.design: MenuDesign`, con `CartaMenu` sumando `"design"` al `Pick`.
    - `PublicOrderStatus.design: MenuDesign` y `PublicOrderStatus.logoUrl: string | null`.
  - `src/components/comensal/menu-app.tsx`: `MenuTheme` y `MenuHero` en la bienvenida (líneas 105-131), y `MenuList` con `intro?: ReactNode` antes del buscador.
  - `src/components/comensal/public-menu.tsx`: `MenuTheme`, y `MenuHero` como `intro`.
  - `src/components/comensal/order-tracker.tsx`: `MenuTheme palette={order?.design.palette ?? null}`.
- Crear:
  - `src/components/comensal/menu-theme.tsx` y `menu-theme.test.tsx`
  - `src/components/comensal/hero.tsx`
  - Pruebas: `public-menu.test.tsx` (amplía la que ya existe)

**Interfaces:**
- Consume `Palette` y `paletteVars` (tarea 2) y `design` de las RPC (tarea 1).
- Produce:
  - `MenuTheme({ palette }: { palette: Palette | null }): null`
  - `MenuHero({ name, logoUrl, welcome, cover }: { name: string; logoUrl: string | null; welcome: string | null; cover: string | null })`
  - `MenuList` acepta `intro?: ReactNode`.

- [ ] **Paso 1: escribir las pruebas que fallan** (jsdom).
  - `menu-theme.test.tsx`:
    - `"escribe la paleta en <html> y la quita al desmontar"`: con `render(<MenuTheme palette={p} />)`, `document.documentElement.style.getPropertyValue("--background")` vale `p.background`. Después de `unmount()`, vale `""`.
    - `"sin paleta no toca nada"`.
  - `public-menu.test.tsx`:
    - `"muestra la portada y la descripción"`: la carta con `design.cover = "https://s/platillos/b1/portada.jpg"` trae un `img` con ese `src` y el texto de bienvenida.
    - `"aplica la paleta del negocio"`: `--card` en `documentElement`.
  - Las demás pruebas de `public-menu.test.tsx` suman `design: { cover: null, palette: null }` a su carta.
- [ ] **Paso 2: verlas fallar.** `./node_modules/.bin/vitest run src/components/comensal` → FAIL.
- [ ] **Paso 3: implementar.**
  - **`MenuTheme`:** con `useEffect`, escribe `paletteVars` y `color-scheme` (`light` si la luminancia del fondo pasa de 0.5) en `document.documentElement.style`, y los quita en el cleanup.
  - **`MenuHero`:**
    - Portada en `aspect-video w-full rounded-2xl object-cover`, sin `lazy`.
    - `Mark` de `size-20`, montado sobre el borde inferior de la portada si existe.
    - El nombre en `font-display text-3xl` y la descripción en `text-muted-foreground`.
  - En la bienvenida de `MenuApp` se cambian el `Mark`, el "Bienvenido a", el `h1` y la bienvenida por `MenuHero`. Se conservan el badge de la mesa y el formulario del nombre.
  - Arreglar los fixtures que `tsc` marque (`TableMenu` y `PublicOrderStatus` en las pruebas).
- [ ] **Paso 4: verlas pasar.** `./node_modules/.bin/vitest run src/components/comensal` → PASS, y `tsc` limpio.

### Task 4: panel `/menu/diseno`

**Archivos:**
- Modificar:
  - `src/lib/restaurant.ts`: `setMenuOrder(kind: "categorias" | "platillos", ids: string[]): Promise<void>`, con `rpc("set_menu_order", { p_kind, p_ids })` y `must`.
  - `src/app/menu/page.tsx`: botón "Diseño del menú" (`Link` a `/menu/diseno`, ícono `Palette`) junto a "Ver mi menú".
- Crear:
  - `src/app/menu/diseno/page.tsx` (client)
  - `src/app/menu/diseno/_components/draft.ts`:
    - `DESCRIPTION_MAX = 300`
    - `type Draft = { welcome: string; cover: string | null; palette: Palette | null }`
    - `validateDraft(d: Draft): string[]`
    - `moveId(ids: string[], id: string, dir: -1 | 1): string[]`
    - `previewMenu(categories: MenuCategory[], items: MenuItem[]): CartaMenu["categories"]`, que deja solo los disponibles, en el orden de `sort` y luego `name`.
  - `src/app/menu/diseno/_components/menu-preview.tsx`: `MenuPreview({ business, draft, categories })`, con `business` igual a `{ name, logoUrl }`.
  - `src/app/menu/diseno/_components/order-editor.tsx`: `OrderEditor({ categories, items, onChange })`.
  - Pruebas: `draft.test.ts` y `diseno.test.tsx` (página, con mocks).

**Interfaces:**
- Consume `paletteErrors`, `paletteVars` y `suggestPalette` (tarea 2); `MenuHero` y `MenuList` (tarea 3); `shrinkPhoto`, `uploadMenuPhoto` y `removeMenuPhoto` de `src/lib/menu-photo.ts`; `patchRestaurant`, `readProfile` y `patchProfile` de `src/app/configuracion/_components/resto-data.ts`; `SaveBar` y `Field` de `src/app/configuracion/_components/fields.tsx`; `cartaUrl` de `src/components/restaurante/qr.tsx`; y `regenerateCatalogToken` de `src/lib/catalogo.ts`.

- [ ] **Paso 1: escribir las pruebas que fallan.**
  - **`draft.test.ts`:**
    - `validateDraft({ welcome: "x".repeat(301), cover: null, palette: null })` da `["La descripción admite hasta 300 caracteres"]`.
    - Con una paleta gris sobre gris, contiene `"El texto no se lee sobre el fondo"`.
    - `moveId(["a","b","c"], "c", -1)` da `["a","c","b"]`. `moveId(["a","b"], "a", -1)` da `["a","b"]` (no se sale de los bordes).
    - `previewMenu` omite un platillo con `available: false`. Una categoría sin disponibles queda con `items: []`.
  - **`diseno.test.tsx`** (jsdom; mocks de `@/lib/restaurant`, `resto-data`, `@/lib/menu-photo`, `@/lib/store` con `useErp` y `sonner`; stub de `ResizeObserver` y `scrollTo`, como en `public-menu.test.tsx`):
    - `"con un color ilegible no deja guardar y lo dice"`: se cambia el texto a `#888888` con el fondo en `#808080`, y Guardar queda desactivado con el aviso visible.
    - `"subir una categoría guarda el nuevo orden"`: el clic en "Subir Bebidas" llama a `setMenuOrder("categorias", [idBebidas, idTacos])`.
    - `"la vista previa muestra la descripción sin guardar"`: escribir en Descripción muestra el texto dentro del marco de la vista previa (`getByTestId("vista-previa")`).
    - `"guardar manda descripción y diseño"`: `patchRestaurant` recibe `{ welcome, design: { cover: null, palette } }`.
- [ ] **Paso 2: verlas fallar.** `./node_modules/.bin/vitest run src/app/menu/diseno` → FAIL.
- [ ] **Paso 3: implementar.**
  - **Página:** carga `getRestaurantSettings()`, `readProfile()` y `listMenu()`. Dos columnas desde `lg`; la vista previa queda `sticky`.
  - **Tarjetas de la izquierda:**
    1. **Marca:** el logo, con el código de `onLogo`, `onRemove` y `removeFile` movido desde `resto-menu.tsx`.
    2. **Portada:** foto con el patrón de `ItemEditor` (se achica al elegirla, se sube al guardar y se borra la anterior al guardar bien o lo subido si falla) y descripción con contador.
    3. **Colores:**
       - 4 filas con `input type="color"` y el hex, con `aria-label` "Color de fondo", "Color de tarjetas", "Color de texto" y "Color de acento".
       - "Usar el tema de la app" pone `palette: null`. Al pulsar "Personalizar colores" estando en `null`, se carga `suggestPalette(profile.accentColor)`.
       - Debajo, los errores de `paletteErrors`.
    4. **Orden:** `OrderEditor`, con botones `aria-label` "Subir <nombre>" y "Bajar <nombre>". Cada movimiento llama a `setMenuOrder` y refleja el cambio en el estado local; si falla, toast y recarga `listMenu()`.
    5. **Enlace:** el bloque se mueve tal cual desde `resto-menu.tsx`.
  - `SaveBar` con `errors={validateDraft(draft)}`.
  - **`MenuPreview`:** un `div` con `data-testid="vista-previa"`, de 390 px de ancho, unos 720 px de alto y `overflow-y-auto`, con `style={draft.palette ? paletteVars(draft.palette) : undefined}` y `bg-background text-foreground`. Adentro, `MenuList readOnly` con `intro={<MenuHero …/>}` y `onPick={() => {}}`.
- [ ] **Paso 4: verlas pasar.** `./node_modules/.bin/vitest run src/app/menu/diseno` → PASS, y `tsc` y `eslint` limpios.

### Task 5: Configuración y validaciones viejas

**Archivos:**
- Modificar:
  - `src/app/configuracion/_components/resto-menu.tsx`: queda solo "Color de la app" (el mismo selector, guardando `profile.accentColor`) y un botón `Link` "Abrir el diseño del menú" a `/menu/diseno`. Se quitan el logo, la bienvenida y el enlace, que ya viven en el panel.
  - `src/app/configuracion/_components/resto.ts`: `validateMenuPublico(welcome, accent)` pasa a `validateAppColor(accent: string | null): string[]`, y se borra `WELCOME_MAX`.
  - `src/app/configuracion/_components/resto.test.ts`: actualiza el `describe`.
  - `src/app/configuracion/page.tsx`: la pestaña `"menu"` cambia su etiqueta de "Menú público" a "Color y menú".

- [ ] **Paso 1: escribir la prueba que falla.** En `resto.test.ts`, `validateAppColor("#b8892b")` da `[]`, `validateAppColor(null)` da `[]` y `validateAppColor("rojo")` tiene largo 1.
- [ ] **Paso 2: verla fallar.** `./node_modules/.bin/vitest run src/app/configuracion` → FAIL.
- [ ] **Paso 3: implementar** el recorte y el renombre.
- [ ] **Paso 4: verla pasar.** El mismo comando → PASS. Luego `grep -rn "validateMenuPublico\|WELCOME_MAX" src` → sin resultados, y `tsc` limpio.

### Task 6: verificación, bitácora y revisión final

**Archivos:**
- Modificar: `CLAUDE.md` (bitácora: entrada nueva, pendientes y conteo de pruebas)

- [ ] **Paso 1: suite completa.** `./node_modules/.bin/vitest run`, `./node_modules/.bin/tsc --noEmit` y `./node_modules/.bin/eslint` sobre los archivos tocados → todo verde.
- [ ] **Paso 2: navegador de Orca**, con la vista de celular (`viewport --width 390 --mobile`):
  - Sin sesión, `/carta/<token>` muestra el tema normal cuando `palette` es `null`.
  - Con un diseño guardado en la nube dentro de una transacción no sirve (la página lo lee fuera de ella). Si hay sesión de la dueña QA, guardarlo desde el panel y revisar `/carta`, `/m/<qr>` y el seguimiento de `A-1`. Si no hay sesión, dejarlo anotado como pendiente.
- [ ] **Paso 3: bitácora.**
  - Entrada nueva fechada el 2026-12-09.
  - En pendientes: "Producción: aplicar `20261209000200` (puede ir antes del deploy: la app vieja ignora `design`)".
  - Actualizar el conteo de pruebas.
