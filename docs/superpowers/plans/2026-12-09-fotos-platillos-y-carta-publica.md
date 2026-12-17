# Fotos de platillos y carta pública: plan de implementación

> **Para agentes:** SUB-SKILL REQUERIDA: usa superpowers:subagent-driven-development (recomendada) o superpowers:executing-plans para implementar este plan tarea por tarea. Los pasos usan casillas (`- [ ]`) para llevar el avance.

**Meta:**
- Subir las fotos de los platillos a un bucket propio, `platillos`.
- Publicar un menú de solo lectura por restaurante en `/carta/<catalog_token>`.
- Darle al dueño un botón para verlo y un enlace para compartirlo.

**Arquitectura:**
- **SQL:** una migración crea el bucket y sus políticas de dueño, y la RPC anon `public_menu`, que es `table_menu` sin la mesa.
- **Fotos en el navegador:** se achican a JPEG de 1600 px como máximo y se suben al guardar el platillo.
- **Carta:** reusa `MenuList` y `Thumb` del menú de mesa.
- **Vista previa:** es un enlace a la carta.

**Tecnología:** Next 16.4.5 (App Router), Supabase (Storage, RPC y RLS), Vitest con Testing Library (jsdom por archivo).

**Diseño:** `docs/superpowers/specs/2026-12-09-fotos-platillos-y-carta-publica-design.md`

## Restricciones globales

- Comentarios en español, de una línea, que explican el porqué. Un límite conocido lleva `// shortcut: <límite>, <cuándo mejorar>`.
- Toda función SQL nueva lleva `revoke execute … from public, anon, authenticated` y después su `grant` explícito.
- Después de cambiar una migración se regenera `DATABASE.sql` con `sh scripts/database-sql.sh`. Revisa con `git diff` que solo cambió lo esperado.
- IDs en el navegador con `newId()` de `src/lib/utils.ts`.
- Binarios locales: `./node_modules/.bin/vitest run`, `./node_modules/.bin/tsc --noEmit` y `./node_modules/.bin/eslint <archivos>`.
- Prohibido `git commit`, `stash`, `checkout`, `reset` y `restore` sin que el usuario lo pida. Hay cambios ajenos sin commit en `item-editor.tsx`, `modifiers-editor.tsx` y `CLAUDE.md`: no los reviertas.
- Bucket `platillos`: público, `file_size_limit` 2097152, `allowed_mime_types` `['image/jpeg']`.
- Foto: JPEG con calidad `0.85`, lado mayor de `1600` px como máximo, ruta `{business_id}/{newId()}.jpg`.
- Mensaje si la imagen no se puede leer: `No se pudo leer la imagen; usa JPG o PNG`.
- Mensaje de la carta que no existe: título `Este menú no está disponible`.

## Puntos que revisar

1. **Archivo que no es imagen o HEIC en la computadora:** sale el error y no se sube ni se guarda nada. Prueba en la tarea 3.
2. **Elegir una foto y luego cancelar el editor:** no se sube nada. Prueba en la tarea 3.
3. **"Quitar" sobre una foto externa (de otro sitio):** se guarda `photo: null` y no se intenta borrar nada fuera del bucket. Pruebas en las tareas 2 (`menuPhotoPath`) y 3.
4. **Token de boutique, token inválido o restaurante vencido en `/carta`:** sale `Este menú no está disponible`, no un error. SQL en la tarea 1 y prueba en la tarea 4.
5. **Mesero o vendedor que intenta subir a `platillos`:** RLS lo rechaza. SQL en la tarea 6.

---

### Tarea 1: Migración (bucket `platillos` y RPC `public_menu`)

**Archivos:**
- Crear: `supabase/migrations/20261209000100_fotos_platillos_y_carta.sql`
- Regenerar: `supabase/DATABASE.sql`

**Interfaces:**
- Produce el bucket `platillos` y `public.public_menu(p_token text) returns json`, con la forma `{ business: { name, logoUrl, accentColor, welcome }, categories: [{ id, name, items: [{ id, name, description, price, photo, modifiers }] }] }`, o `null`.

- [ ] **Paso 1: escribir la migración.**
  - Bucket con `insert … on conflict (id) do update`, igual que `logos` en `20261019000400_storage.sql`.
  - Cuatro políticas en `storage.objects` (`select`, `insert`, `update` y `delete`) `to authenticated`, con la condición `bucket_id = 'platillos' and (select public.is_restaurant_owner()) and (storage.foldername(name))[1] = (select public.current_business_id())::text`. Los nombres: "dueño de restaurante lee/sube/reemplaza/borra fotos de platillos".
  - `public_menu` es `language sql stable security definer set search_path = public`. Copia el `select` de `table_menu` de `20261102000300_menu_mensaje.sql` sin `table`, `cardAtTable` ni `methods`. Parte de `public.businesses b`, con `cross join lateral public.membership(b) m` y el `left join` a `settings` (`restaurant` y `profile`), y filtra con `where b.catalog_token = p_token and b.kind = 'restaurante' and m.state in ('prueba', 'activa', 'gracia')`.
  - `revoke execute on function public.public_menu(text) from public, anon, authenticated;` y `grant execute … to anon, authenticated;`.
- [ ] **Paso 2: regenerar el SQL.** `sh scripts/database-sql.sh` y luego `git diff --stat supabase/DATABASE.sql`. Esperado: solo se agrega el bucket, las políticas y la función.
- [ ] **Paso 3: aplicarla en la nube de pruebas.** `supabase migration list --linked`, después `supabase db push --linked --dry-run`, que debe mostrar solo `20261209000100`, y al final `supabase db push --linked`.
- [ ] **Paso 4: probar en SQL**, cada caso con `supabase db query --linked "begin; …; rollback;"`:
  - `select public_menu(catalog_token) is not null from businesses where name = 'QA Restaurante'` → `t`.
  - Lo mismo con el token de `QA Boutique` → `t` para `is null`.
  - `select public_menu('no-existe') is null` → `t`.
  - `update menu_items set available = false where name = 'QA Taco'`: el JSON ya no trae "QA Taco".
  - Restaurante vencido (`trial_ends_at` y `paid_until` en el pasado; revisa `membership()` en `20261025000100_plan_unico.sql`) → `null`.
  - `set local role anon; select public_menu('x');` → sin `permission denied`.

### Tarea 2: ayudantes de foto (`src/lib/menu-photo.ts`)

**Archivos:**
- Crear: `src/lib/menu-photo.ts` y `src/lib/menu-photo.test.ts`

**Interfaces:**
- Consume el bucket `platillos` (tarea 1).
- Produce:
  - `fitWithin(width: number, height: number, max = 1600): { width: number; height: number }`
  - `menuPhotoPath(url: string | null): string | undefined`
  - `shrinkPhoto(file: File): Promise<Blob>`
  - `uploadMenuPhoto(businessId: string, photo: Blob): Promise<string>`, que devuelve la URL pública.
  - `removeMenuPhoto(url: string | null): Promise<void>`

- [ ] **Paso 1: escribir la prueba que falla** (entorno node).

```ts
describe("fitWithin", () => {
  it("achica al lado mayor de 1600 sin deformar y nunca agranda", () => {
    expect(fitWithin(4000, 3000)).toEqual({ width: 1600, height: 1200 });
    expect(fitWithin(3000, 4000)).toEqual({ width: 1200, height: 1600 });
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
    expect(fitWithin(16000, 5)).toEqual({ width: 1600, height: 1 });
  });
});
describe("menuPhotoPath", () => {
  it("solo reconoce fotos del bucket platillos", () => {
    expect(menuPhotoPath("https://x.supabase.co/storage/v1/object/public/platillos/b1/a.jpg")).toBe("b1/a.jpg");
    expect(menuPhotoPath("https://x.supabase.co/storage/v1/object/public/platillos/b1/a.jpg?v=2")).toBe("b1/a.jpg");
    expect(menuPhotoPath("https://otro.com/taco.jpg")).toBeUndefined();
    expect(menuPhotoPath(null)).toBeUndefined();
  });
});
```

- [ ] **Paso 2: verla fallar.** `./node_modules/.bin/vitest run src/lib/menu-photo.test.ts` → FAIL, porque el módulo no existe.
- [ ] **Paso 3: implementar.**
  - `fitWithin` redondea y usa 1 px como mínimo.
  - `menuPhotoPath` sigue el patrón de `pathOf` en `resto-menu.tsx`, con `BUCKET = "platillos"`.
  - `shrinkPhoto`: `createImageBitmap(file)` → canvas con `fitWithin` → `toBlob("image/jpeg", 0.85)`. Cualquier falla lanza `new Error("No se pudo leer la imagen; usa JPG o PNG")`.
  - `uploadMenuPhoto` sube con `upsert: false` y `contentType: "image/jpeg"` a `${businessId}/${newId()}.jpg`, y devuelve `getPublicUrl(path).data.publicUrl`.
  - `removeMenuPhoto` no hace nada si `menuPhotoPath` da `undefined`. Si no, llama a `remove([path])` y se traga el error, como `removeFile` del logo.
- [ ] **Paso 4: verla pasar.** El mismo comando → PASS.

### Tarea 3: subir la foto en `ItemEditor`

**Archivos:**
- Modificar: `src/app/menu/_components/item-editor.tsx` (campo "Foto", líneas 135-138; `validateItem`, líneas 37-38; `save`)
- Pruebas: `src/app/menu/_components/item-editor.test.tsx`

**Interfaces:**
- Consume `shrinkPhoto`, `uploadMenuPhoto` y `removeMenuPhoto` (tarea 2), y `useErp((s) => s.profile?.businessId)` de `@/lib/store`.

- [ ] **Paso 1: escribir las pruebas que fallan.**
  - Mocks:
    - `@/lib/menu-photo`: `shrinkPhoto` resuelve con `new Blob(["x"])`, `uploadMenuPhoto` resuelve con `NEW = "https://s/storage/v1/object/public/platillos/b1/n.jpg"` y `removeMenuPhoto` es un `vi.fn()`.
    - `@/lib/store` agrega `useErp: (sel) => sel({ profile: { businessId: "b1" } })`.
    - `URL.createObjectURL = vi.fn(() => "blob:x")` y `URL.revokeObjectURL = vi.fn()`.
  - El `<input type="file">` lleva `aria-label="Foto del platillo"`.
  - Casos:
    - `"sube la foto al guardar y guarda su dirección"`: elige un archivo y luego Guardar. `uploadMenuPhoto` se llama con `("b1", blob)` y `saveMenuItem` con `objectContaining({ photo: NEW })`.
    - `"si guardar falla, borra la foto que subió"`: `saveMenuItem` rechaza, y entonces `removeMenuPhoto` se llama con `NEW`.
    - `"al cambiar la foto borra la anterior"`: con `item.photo = OLD`, elige un archivo nuevo y guarda. `removeMenuPhoto` se llama con `OLD` y no con `NEW`.
    - `"Quitar guarda sin foto y borra la anterior"`: con `item.photo = OLD`, Quitar y luego Guardar. `photo: null` y `removeMenuPhoto(OLD)`.
    - `"cancelar no sube nada"`: elige un archivo y luego Cancelar. `uploadMenuPhoto` no se llama.
    - `"una imagen que no se puede leer no cambia la foto"`: `shrinkPhoto` rechaza con el mensaje de las restricciones. Sale `toast.error` con ese mensaje, Guardar no sube nada y guarda `photo: null`.
- [ ] **Paso 2: verlas fallar.** `./node_modules/.bin/vitest run src/app/menu/_components/item-editor.test.tsx` → FAIL.
- [ ] **Paso 3: implementar.**
  - Estado `pick: Blob | null` con la foto ya achicada (se achica al elegirla, para avisar antes del error) y `form.photo`, la URL guardada.
  - Vista previa con `URL.createObjectURL(pick)`, o si no hay, con `form.photo`. Botones "Subir foto"/"Cambiar foto" y "Quitar".
  - `save`:
    1. Si hay `pick`, `uploadMenuPhoto` primero.
    2. Después, `saveMenuItem` con `photo: nueva ?? (form.photo || null)`.
    3. Si `saveMenuItem` falla y hubo subida, `removeMenuPhoto(nueva)`.
    4. Si sale bien y `item?.photo` cambió, `removeMenuPhoto(item.photo)`.
  - Se borran de `validateItem` las dos reglas de la URL.
- [ ] **Paso 4: verlas pasar.** El mismo comando → PASS, junto con las pruebas viejas del archivo.

### Tarea 4: la carta pública `/carta/[token]`

**Archivos:**
- Modificar:
  - `src/lib/restaurant.ts`, junto a `fetchTableMenu`.
  - `src/components/comensal/menu-app.tsx`: exportar `MenuList` y `Thumb`.
  - `src/components/comensal/public-path.ts` y `public-path.test.ts`.
- Crear:
  - `src/components/comensal/public-menu.tsx` y `public-menu.test.tsx`
  - `src/app/carta/layout.tsx` y `src/app/carta/[token]/page.tsx`

**Interfaces:**
- Consume la RPC `public_menu` (tarea 1).
- Produce:
  - `export type CartaMenu = Pick<TableMenu, "business" | "categories">`
  - `fetchCarta(token: string): Promise<CartaMenu | null>`
  - `PublicMenu({ token }: { token: string })`
  - Los props de `MenuList` cambian a `menu: Pick<TableMenu, "categories">` y se agrega `readOnly?: boolean`, que oculta la etiqueta "Elegir/Agregar".

- [ ] **Paso 1: escribir las pruebas que fallan.**
  - `public-path.test.ts`: `"/carta/abc"` es pública y `"/cartas"` no.
  - `public-menu.test.tsx` (jsdom), con `fetchCarta` en mock:
    - `"muestra los platillos sin carrito"`: aparecen el nombre del negocio y el platillo, y no hay texto `/carrito/i` ni `/Agregar/`.
    - `"el detalle muestra las opciones con su precio extra"`: al tocar el platillo aparece el nombre de la opción y `+$10.00`.
    - `"un token que no sirve muestra que no está disponible"`: `fetchCarta` resuelve con `null` → aparece `Este menú no está disponible`.
- [ ] **Paso 2: verlas fallar.** `./node_modules/.bin/vitest run src/components/comensal` → FAIL.
- [ ] **Paso 3: implementar.**
  - `isPublicPath` suma `pathname === "/carta" || pathname.startsWith("/carta/")` y se actualiza su comentario.
  - `PublicMenu`:
    - Copia la carga, el reintento y el `Skeleton` de `MenuApp`.
    - El encabezado (`top`) lleva `Mark`, el nombre y la bienvenida.
    - `MenuList readOnly`, sin `foot`.
    - El detalle es un componente local `ItemDetail`: `BackButton` "Volver al menú", `Thumb` de `h-56 w-full`, nombre, descripción, precio y cada grupo como lista de `nombre` con `+precio_extra` ("Agotado" si `!disponible`).
  - El layout copia `src/app/m/layout.tsx` con `title: "Menú"`.
- [ ] **Paso 4: verlas pasar.** El mismo comando → PASS.

### Tarea 5: "Ver mi menú" y el enlace en Configuración

**Archivos:**
- Modificar:
  - `src/components/restaurante/qr.tsx`, junto a `tableUrl`.
  - `src/app/menu/page.tsx`: las `actions` de `PageHeader`.
  - `src/app/configuracion/_components/resto-menu.tsx`

**Interfaces:**
- Consume `regenerateCatalogToken()` de `src/lib/catalogo.ts:96`, que ya actualiza el store, y `useErp((s) => s.business?.catalogToken)`.
- Produce `export const cartaUrl = (token: string) => \`${window.location.origin}/carta/${token}\``.

- [ ] **Paso 1: botón en `/menu`.** Antes de "Nuevo producto" va un `Button variant="outline" asChild` con `<a href={cartaUrl(token)} target="_blank" rel="noopener">`, ícono `ExternalLink` y el texto "Ver mi menú". Solo aparece si hay token.
- [ ] **Paso 2: bloque "Enlace del menú" en `RestoMenuSection`.**
  - Un `Input` de solo lectura con el URL y los botones "Copiar enlace" (con el mismo manejo de error que `copy` en `inventario/page.tsx:399`), "Ver mi menú" y "Cambiar enlace".
  - "Cambiar enlace" pide confirmar en línea con un estado `confirming`, como `renew` en `inventario/page.tsx:408`, con el aviso "El enlace anterior dejará de funcionar".
  - Al confirmar sale el toast "Enlace nuevo generado; el anterior ya no sirve".
- [ ] **Paso 3: revisar.** `./node_modules/.bin/tsc --noEmit` y `./node_modules/.bin/eslint src/app/menu src/app/configuracion src/components/restaurante/qr.tsx` → sin errores. Esta tarea no lleva prueba propia porque solo conecta piezas; se revisa en la tarea 6.

### Tarea 6: verificación de punta a punta y bitácora

**Archivos:**
- Modificar: `CLAUDE.md` (bitácora: entrada nueva y "Pendientes abiertos")

- [ ] **Paso 1: pruebas completas.** `./node_modules/.bin/vitest run`, `./node_modules/.bin/tsc --noEmit` y `./node_modules/.bin/eslint` sobre los archivos tocados → todo verde. Anota el conteo nuevo de pruebas (antes eran 720).
- [ ] **Paso 2: RLS de Storage en SQL**, con `begin; set local role authenticated; set local request.jwt.claims = '{"sub":"<uid>","role":"authenticated"}'; insert into storage.objects (bucket_id, name) values ('platillos', '<negocio>/t.jpg'); rollback;`:
  - Con el uid de la dueña QA (y el negocio activo QA Restaurante) → se inserta.
  - Con el uid del vendedor QA → `new row violates row-level security policy`.
  - Con la carpeta de otro negocio → se rechaza.
- [ ] **Paso 3: navegador de Orca, con el perfil `qa-dueno`, en QA Restaurante.**
  - Editar "QA Taco", subir una foto de más de 2000 px y guardar. Debe pesar menos de 600 KB en Storage.
  - Ver la foto en `/m/<qr>` y en `/carta/<token>`.
  - "Ver mi menú" abre la carta.
  - "Cambiar enlace" invalida el token viejo: el viejo muestra `Este menú no está disponible` y el nuevo carga.
- [ ] **Paso 4: bitácora.**
  - Entrada nueva fechada el 2026-12-09: qué se hizo, por qué, estado y archivos.
  - En "Pendientes abiertos": "Producción: aplicar `20261209000100` antes de desplegar la app".
