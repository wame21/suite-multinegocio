# Suite ERP multinegocio: guía para Claude

ERP en la nube para boutiques y restaurantes: una app Next.js 16 y una base de Supabase para muchos negocios, separados por `business_id` y RLS. El README explica producto, montaje y módulos; aquí van las reglas de trabajo, las convenciones y la bitácora de decisiones.

## Reglas de trabajo (las fijó el usuario)

1. **Idioma:** responde siempre en español.
2. **Respuestas cortas:** usa la skill `caveman` en el chat, para gastar pocos tokens de salida. Código, comentarios, commits, docs y este archivo van en prosa normal.
3. **Escritura de código:** usa la skill `ponytail:ponytail`: el cambio completo más chico, reusar lo que ya existe y una prueba chica para lógica nueva no trivial. Para auditar el repo usa `ponytail:ponytail-audit`; para revisar un cambio, `ponytail:ponytail-review`; para listar atajos `shortcut:`, `ponytail:ponytail-debt`.
4. **Skills de proceso pertinentes:**
   - `superpowers:test-driven-development` en todo arreglo o función: primero una prueba que falle.
   - `superpowers:verification-before-completion` antes de decir "listo".
   - `surgical-patch` para bugs.
   - `superpowers:systematic-debugging` o `investigate-first` si la causa no es clara.
   - `migration` para cambios de SQL.
   - `safe-refactor` para reestructurar.
   - `superpowers:brainstorming` antes de una función nueva.
5. **Orquestación con escalamiento de modelos:** el coordinador decide si lanza agentes (subagentes o agentes de Herdr, ver abajo). No hace falta que el usuario lo pida. Lanza agentes cuando la tarea es compleja, tiene varias partes independientes o llenaría este chat de contexto (leer muchos archivos, revisar diffs grandes). Las tareas chicas las hace el coordinador. Ajusta el modelo y el razonamiento a la complejidad de cada tarea, empezando por Sonnet 5.5. (Lo decidió el usuario el 2026-12-09.)
6. **Git:** no hagas commit ni push sin que el usuario lo pida. Nunca uses `git stash` a secas: el stash se comparte con otros worktrees.
7. **Bitácora:** al terminar cada tarea, agrega una entrada a la bitácora de este archivo (fecha, qué, por qué, estado y archivos) y actualiza el estado de las entradas que la tarea cambie.

### Orquestación de agentes (Herdr)

- **CLI:** `hc` (herdr-core; no es `herdr`, que es la TUI). Al empezar, carga el manual con `hc --skill`, y con `herdr-app --skill` si vas a mover paneles. No uses las skills `orchestration` ni `orca-cli`: son de Orca.
- **Arranque:** un comando por tarea. El id del espacio sale de `herdr-app ls`; sin la etiqueta `herdr.space`, el agente queda oculto en la app.
  `hc run --bg --name <nombre> --cwd <repo> --label herdr.space=<id> -- claude "<spec>" --model <modelo> --effort <nivel>`
- **Escalamiento** (nunca por debajo de Sonnet 5.5):

  | Complejidad | Modelo | `--effort` |
  |---|---|---|
  | Trivial: 1-2 líneas, un archivo, regla clara | `claude-sonnet-5-5` | `low` |
  | Pequeña con cuidado: sintaxis de librería, revisar llamadores, ambiente | `claude-sonnet-5-5` | `medium` |
  | Varios archivos, hooks de React, pruebas con mocks | `claude-sonnet-5-5` | `high` |
  | Concurrencia, consistencia de datos, store global, dinero o seguridad en SQL | `claude-opus-5-5` | `high` |

  Si un worker falla o duda, repite la tarea un nivel arriba.
- **Paralelo:** hasta 4 agentes a la vez. Cada uno tiene archivos propios. Si dos tareas tocan el mismo archivo o la misma función, las hace un solo agente o van en orden.
- **Worktree:** usa el repo actual mientras haya trabajo sin commit: un worktree nuevo sale de la rama base y no lo ve.
- **El spec de cada agente lleva:**
  - las skills que debe invocar: `ponytail:ponytail`, `caveman`, `surgical-patch`, `superpowers:test-driven-development` y `superpowers:verification-before-completion`, más `migration` si toca SQL;
  - el bug con `archivo:línea` y el arreglo esperado;
  - los archivos que puede editar y los que editan otros agentes al mismo tiempo;
  - la prohibición de `git commit`, `stash`, `checkout`, `reset` y `restore`, de revertir cambios ajenos y de lanzar más agentes;
  - los comandos con binarios locales;
  - la evidencia que debe entregar: prueba que falla y luego pasa, vitest completo, `tsc` y `eslint`;
  - cómo avisar al terminar o atorarse: `hc send <id del coordinador> "<resultado>"` (tu id está en `$HC_TERMINAL_ID`).
- **El coordinador:**
  - espera con `hc wait --children all`, una sola espera por llamada, sin `sleep` ni bucles;
  - lee la salida con `hc read <nombre> --lines 100`; un agente en `blocked` pide permiso o respuesta: pregunta al usuario;
  - revisa el diff de cada agente antes de reportar;
  - vuelve a correr pruebas solo si hay huecos o contradicciones;
  - al aceptar el trabajo, cierra solo sus agentes: `hc kill <nombre>` y `hc rm <nombre>`. Los hijos también se cierran cuando termina la sesión del coordinador.

## Ambiente

- **Sistema:** Windows 11, con Git Bash y PowerShell.
- **Pruebas sin pnpm:** `pnpm` no está en el PATH de las herramientas. Usa `./node_modules/.bin/vitest run`, `./node_modules/.bin/tsc --noEmit` y `./node_modules/.bin/eslint <archivos>`. A 2026-12-16 hay 777 pruebas, y `tsc` y `eslint` pasan limpios.
- **`DATABASE.sql`:** `sh scripts/database-sql.sh` (lo mismo que `pnpm db:sql`) REESCRIBE `supabase/DATABASE.sql`. Córrelo solo después de cambiar una migración, y revisa con `git diff` que solo cambió lo esperado.
- **Sin Docker** (2026-12-08): no hay Supabase local, así que aquí no corren `db:test`, `db:flows`, `smoke` ni las pruebas SQL de `scripts/*.sql`. No instales Docker sin preguntar.
- **Supabase en la nube = PRODUCCIÓN** (lo confirmó el usuario el 2026-12-16): proyecto `Suite-ERP`, ref `orpjptxcrdajekhvmezj`; `.env.local` apunta ahí. No hay base de pruebas: lo que se corra o se guarde desde `next dev` queda en producción.
  - `db push` y `functions deploy` solo con permiso explícito. Antes de `db push`, corre `migration list --linked` y `db push --linked --dry-run`.
  - `supabase db query --linked "<sql>"` corre SQL. Toda escritura de prueba va dentro de `begin … rollback`; nunca fuera sin permiso.
  - Las funciones se despliegan sin Docker con `functions deploy <fn> --no-verify-jwt --use-api --project-ref orpjptxcrdajekhvmezj`.
  - El auto mode NO permite leer la llave `service_role`; no lo intentes por otra vía.
- **Correos en esa nube:**
  - El registro pide confirmar el correo.
  - El SMTP de Supabase permite muy pocos correos por hora ("Se alcanzó el límite de correos de registro").
  - Rechaza `example.com`: las cuentas QA usan `@mailinator.com` y se confirman abriendo el buzón público en el navegador.
- **Datos QA** (las dos cuentas están bloqueadas desde el 2026-12-16; no las desbloquees sin permiso):
  - Dueña `qa-dueno-1208@mailinator.com`.
  - Vendedor `qa-vendedor-1208@mailinator.com` en QA Boutique (sucursal Principal), con su cliente "QA Cliente Mayorista" y la cotización `COT-0001`.
  - "QA Restaurante": 6 mesas, plato "QA Taco", pedido viejo `A-1`.
  - "QA Boutique": producto "QA Blusa" a $175, nivel "QA Mayoreo 30%", venta `V-1001`.
  - Código de invitación del restaurante `W57VV67G`; de la boutique `PQ3VHPTF`.
- **Navegador:** Herdr no trae uno. Para verificar pantallas usa Claude in Chrome (skill `claude-in-chrome`) o `playwright-core`, que ya es dependencia. Si el `next dev` del usuario ya corre en el puerto 3000, reúsalo.
- **Supabase local:** si existe, el contenedor es `supabase_db_clotinghluiggi`. Nunca corras `supabase db reset` ni otra operación que borre datos sin permiso explícito; usa `supabase migration up --local`.
- **Next.js 16.4.5:** esta versión trae cambios que rompen APIs, convenciones y estructura respecto a lo que conoces. Lee la guía en `node_modules/next/dist/docs/` antes de escribir código y respeta los avisos de deprecación. El middleware vive en `src/proxy.ts`.
- **`AGENTS.md`:** `next dev` lo crea o lo borra según su opción de reglas para agentes. En este proyecto está apagada y el archivo no existe: no lo restaures.
- **Documentos que no existen:** varios comentarios citan `.audit/*.md`, `.design/contrato-bd.md` y `docs/arquitectura-saas.md`, pero esos archivos no están en el repo.

## Convenciones del proyecto

- **Migraciones:** son la fuente de verdad. Nunca edites una migración ya aplicada: crea `supabase/migrations/AAAAMMDDhhmmss_nombre.sql`. Una migración que todavía no tiene commit ni se aplicó en producción sí se edita. Después de cualquier cambio, regenera `DATABASE.sql`.
- **Permisos de funciones:** desde `20261103000101` toda función nueva nace sin EXECUTE para anon y authenticated: lleva `revoke` y un `grant` explícito. Un valor nuevo de un enum va en su propia migración.
- **RLS:**
  - Las políticas usan `business_id = (select public.current_business_id())` más un helper de rol: `member_role()`, `is_owner()`, `is_member()`, `is_restaurant_staff()` o `is_restaurant_owner()`.
  - `member_role()` ya revisa que la membresía deje operar (prueba, activa o gracia).
  - Las tablas sensibles se escriben solo por RPC `security definer set search_path = public`. El servidor recalcula precios, totales y estados; nunca confía en el navegador.
- **Lo público:**
  - Anon entra solo por RPC con token: `table_menu`, `table_order_status`, `call_waiter`, `table_call`, `public_catalog`…
  - Las escrituras públicas pasan por Edge Functions con límite por IP: `table-order`, `invite-lookup` y `catalogo-solicitud`. Usan la tabla `invite_attempts` y `clientKey()` de `supabase/functions/table-order/request.ts`.
  - Los errores que el usuario puede corregir llevan errcode `PT4xx` (HTTP 4xx).
- **Realtime:**
  - Usa `postgres_changes` con `filter: business_id=eq.<id>`, y nombre de canal con `newId()`.
  - Lee al montar y vuelve a leer en cada `SUBSCRIBED`, porque Realtime no reenvía lo que pasó con el canal caído.
  - Junta en un búfer los eventos que llegan durante una lectura y mézclalos con lo leído; nunca mezcles con el estado viejo.
  - Los DELETE no se filtran ni pasan por RLS, y su `payload.old` trae solo la llave primaria.
- **Reglas duplicadas en SQL y TS** (cambia las dos juntas):
  - Precio de mayoreo: `tierPrice` en `src/lib/wholesale.ts` y `round(p*(1-d)/5)*5` en `check_sale_items`, `catalog_items` y las RPC del catálogo.
  - La regla de membresía ya vive solo en SQL (`membership()`); no la copies en TS ni en Edge Functions: pide a la base la lista ya filtrada.
- **Código:**
  - Comentarios en español, de una línea, que expliquen el porqué; `src/lib/wholesale.ts` tiene algunos en inglés.
  - Un límite conocido lleva `// shortcut: <límite>, <cuándo mejorar>`.
  - Las pruebas van junto al código (`*.test.ts(x)`) y Vitest corre en la zona `America/Mexico_City`.
- **IDs en el navegador:** `newId()` de `src/lib/utils.ts`, porque `crypto.randomUUID` no existe en http por la IP de la red.

## Bitácora de decisiones

Estados: **vigente**, **reemplazada** (dice por qué), **arreglado**, **en curso** y **pendiente**.

### Historia (commits)

- **2026-09-29 Estado base:** ERP de una sola boutique (Luiggi).
- **2026-09-30 POS restringido a la sucursal del vendedor:** se aplica en la app y en `create_order`. Vigente.
- **2026-10-19 SaaS multi-negocio (PR #1):** `business_id` + RLS en todo. Nombre, sucursales, folios, categorías, tallas, mayoreo, comisiones y paqueterías se configuran por negocio. El registro crea un negocio o entra con código de invitación (queda pendiente de aprobación). Vigente.
- **2026-10-20 Pruebas y decisiones de producto (PR #2):**
  - Vitest, `db-test`, `db-flows` y `smoke`.
  - El costo vive aparte en `product_costs` y `order_costs`, solo para el dueño, y lo calcula el servidor.
  - `orders.pickup` reemplaza el texto en las notas.
  - `set_order_status` valida las transiciones.
  - El límite de invitaciones pasa a la Edge Function `invite-lookup` (30 por IP cada 10 min, IP de `cf-connecting-ip`), porque `x-forwarded-for` lo altera el cliente.

  Vigente.
- **2026-10-20 Membresías Lite/Plus/Pro por módulo (PR #3):** REEMPLAZADA el 2026-10-25 por el plan único: lo pedía el negocio, y los módulos complicaban RLS y RPC.
- **2026-10-25 Plan único (PR #4):**
  - Todos los módulos durante prueba, activa o gracia.
  - Al vencer o al suspender, la base niega todo salvo el perfil y `my_membership`. No se borra nada.
  - Cobro manual con `admin_mark_paid`.
  - Precios y datos de cobro en `platform_settings`, editables en `/admin` (arrancó en $1,199/mes + $3,599 de alta).
  - Diseño Glass Atelier y `demo-seed`.

  Vigente.
- **2026-10-28 Alta con revisión (PR #5):** sin SMTP no se confirma el correo, así que cada negocio nuevo nace "en revisión" hasta que el admin lo acepta. Rechazar no borra nada. La prueba de 14 días corre desde la aceptación. Se pide confirmar la contraseña. Vigente.
- **2026-11-01 `create_order` seguro:**
  - El vendedor sale del perfil.
  - El estado sale de los pagos.
  - Quien no es dueño no vende abajo del precio de catálogo o del nivel de mayoreo.
  - Se rechazan NaN e infinitos.

  Vigente; los renglones y el piso de precio pasaron a `check_sale_items` en `20261103000101`.
- **2026-11-03 Suite multi-negocio con restaurante (PR #6):**
  - `business_members` y negocio activo. El giro (boutique o restaurante) es fijo.
  - Restaurante: mesas con QR, menú con modificadores, caja, cocina y mesas en vivo. El pedido de mesa entra por la Edge Function `table-order`, con límite por IP; el servidor recalcula los precios.
  - Cierre de la auditoría de seguridad (`.audit` S1, DB-xx, APP-xx): grants explícitos, CSP con nonce en `src/proxy.ts`, cotizaciones solo por RPC (`set_quote_status`, `save_quote` recalcula) y bitácora de `platform_settings`.
  - Rol encargado: mueve inventario y cancela pedidos; el vendedor ya no.
  - Solo el dueño de un restaurante gestiona mesas.

  Vigente.
- **2026-11-13 Catálogo de boutique (PR #8):**
  - PDF con la Edge Function `catalogo-pdf`, cron cada 10 min con `pg_cron` y secretos en Vault.
  - Catálogo público `/c/[token]` con carrito y solicitudes, por `catalogo-solicitud` con Turnstile y límites por IP y por teléfono.
  - El login ya no lleva captcha; Turnstile queda solo en el catálogo.

  Vigente.
- **2026-12-07:**
  - Next 16.4.3 → 16.4.5 por 7 avisos de seguridad (PR #7).
  - `DATABASE.sql` se regeneró porque le faltaba una migración. Lección: regenéralo siempre.
  - El README quedó al día.
- **2026-12 Rama `wame21/mapa-de-mesas` (PR #9, 2026-12-08):**
  - Plano del salón por área: `pos_x`, `pos_y` y `shape` en `dining_tables`, en un lienzo de 1000×700. `null` = la mesa se acomoda sola.
  - Llamadas al mesero (`table_calls`): una abierta por mesa, 30 s de espera después de atender, y una llamada de más de 2 h se cierra sola cuando la mesa vuelve a llamar.
  - `alert.ts`: sonido, vibración y pantalla encendida.
  - `newId()`.
  - Migración `20261207000100_mapa_y_llamadas.sql` y prueba SQL `scripts/mapa-y-llamadas.sql`.

### Auditoría 2026-12-08 (`ponytail:ponytail-audit`) y arreglos

Run de Orca `run_347eda1667a3`. Todo se fusionó a `main` el 2026-12-08: el PR #9 (merge `b83ffd5`; código en `f4c81bf`, guía en `77d7c1e`) y el PR #10 con lo último de la bitácora, que llegó después de fusionar el #9. No fusiones un PR sin que el usuario lo pida.

1. **Las pantallas en vivo perdían cambios al reconectar Realtime.** ARREGLADO (ola 1, Opus high).
   - `subscribeTableOrders` y `subscribeTableCalls` reciben `onJoin`, que corre en cada `SUBSCRIBED`.
   - `useRestaurantLive` y `useTableCalls` leen al montar y en cada unión. Guardan en un búfer los eventos de la lectura en curso, reemplazan la lista y descartan lecturas viejas.
   - El store de boutique recarga las tablas cargadas en cada reunión.
   - Decisión: la lectura doble al montar se queda. La primera carga la pantalla aunque Realtime nunca conecte; la segunda cubre el hueco entre esa lectura y la unión al canal.
2. **Los pedidos abiertos de más de 24 h desaparecían y bloqueaban la mesa** (tope de 8 abiertos por mesa). ARREGLADO (ola 1, Sonnet medium): `listTableOrders` usa `.or(created_at.gte."<since>",status.in.(por_pagar,pagado,en_preparacion,terminado))`.
3. **`tierPrice` daba $5 menos que la base** (por ejemplo, $175 con 30% daba 120 en la app y 125 en la base). ARREGLADO (ola 1, Sonnet low) con `Math.round(x / 5 + 1e-9) * 5`.
   - No sirvió redondear a centavos primero: crea un doble redondeo ($771.50 con 7% → 720 en vez de 715).
   - El épsilon empata con el decimal exacto en todos los precios de $1 a $5,000 con 15 descuentos.
4. **A `table_calls` le faltaba un índice para la espera de 30 s.** ARREGLADO: `table_calls_table_idx (table_id, attended_at desc)`.
   - Primero se agregó editando `20261207000100` (ola 2), pero esa migración ya estaba aplicada en la nube.
   - Se movió a `20261208000200_indice_llamadas.sql` con `if not exists`, y ya está aplicada y verificada en la nube.
5. **Realtime sin filtro por negocio.** ARREGLADO (ola 2).
   - Restaurante (Sonnet high): las funciones `subscribe*` reciben `businessId` y los hooks lo toman de `useErp`; sin id, no leen ni se suscriben.
   - Boutique (Opus high, junto con el 6): cada `channel.on` del canal `erp` lleva el filtro.
6. **El store de boutique recargaba la tabla completa en cada evento.** ARREGLADO (ola 2, Opus high).
   - orders, customers, quotes y expenses aplican `payload.new` con `upsert`. Expenses se reordena por fecha descendente; orders conserva sus costos y quotes usa el costo de los productos en memoria.
   - Un DELETE quita la fila solo si su id está en la lista.
   - `order_costs` pone los costos en su pedido; si el pedido aún no está en la lista, recarga orders.
   - Si la tabla no está cargada o tiene una lectura en camino, usa `schedule` como antes. Por eso `reload()` ahora se anota en `inflight` mientras lee.
   - Siguen con `schedule`: stock y movements, products, branches, settings y product_costs.
   - PENDIENTE: pruebas propias para `order_costs` en memoria, quotes, customers, expenses y el registro de `reload` en `inflight`.
7. **Una mesa que cambiaba de área quedaba encima de otra.** ARREGLADO (ola 2, Sonnet low): al cambiar de área, `TableDialog` manda `x: null, y: null`. No lleva prueba: `TableDialog` no se exporta y la página necesitaría muchos mocks.
8. **`allowedDevOrigins` con una IP de la red en `next.config.ts`.** RESUELTO: se quitó. Para probar desde el celular, vuelve a agregarlo solo en local y no lo subas.
9. **`activo()` en `catalogo-pdf` copiaba la regla de `membership()`.** ARREGLADO (ola 3, Sonnet medium).
   - Migración nueva `20261208000100_catalogo_cron_membresia.sql` con `catalog_cron_businesses()`: devuelve las boutiques en prueba, activa o gracia y solo la ejecuta `service_role`.
   - `cron()` usa esa RPC y se borró `activo()`. `DATABASE.sql` regenerado.
   - Casos nuevos en `scripts/db-test.mjs`: la boutique en gracia entra; la vencida y la que está en revisión no; anon y authenticated reciben `permission denied`.
   - Aplicada y desplegada en la nube de pruebas (2026-12-08).
   - En producción, la migración va antes que la función: si la función nueva sale primero, el cron falla.

**Verificación en la nube con el navegador de Orca (2026-12-08):**
- **#7 ✅** Una mesa movida a otra área quedó con `pos_x/pos_y = null` y se acomodó junto a la otra, no encima.
- **#5 ✅** `realtime.subscription` muestra `business_id=eq.<negocio>` en los canales del restaurante y en los 10 del canal `erp`.
- **#1 ✅** Con la página sin conexión y el websocket cerrado, una llamada hecha durante el corte apareció unos 6 s después de reconectar, sin recargar.
- **#2 ✅** El pedido `A-1`, de hace 48 h y por pagar, se ve en Caja y se puede cancelar. PostgREST real responde 200 al filtro `or=`.
- **#6 ✅** La venta del POS llegó a Pedidos sin un `GET /orders` nuevo.
- **#4 ✅** El `explain` usa `table_calls_table_idx` con `Index Cond` en `(table_id, attended_at)`.
- **#9 ✅**
  - `catalog_cron_businesses()` devuelve lo mismo que la regla escrita aparte.
  - Con `begin … rollback`, una boutique en revisión o vencida sale de la lista y una en gracia entra.
  - anon recibe `permission denied`.
- **#3 ✅**
  - La app muestra $125 para $175 con 30%.
  - `check_sale_items`, sin sesión y por lo tanto como no dueño, acepta 125 y rechaza 120 con "Precio menor al de catálogo".
  - De punta a punta, la cuenta de vendedor guardó la cotización `COT-0001` (nivel `qa30`, `2 x 125`, total $250) y `save_quote` respondió 200.

**Lecciones de esa verificación:**
- La migración `20261207000100` estaba aplicada en la nube a mano, sin registro en el historial. Se comparó el esquema, se registró con `migration repair --status applied`, y el índice del #4 pasó a una migración aparte (`20261208000200`, con `if not exists`) en vez de editar una que ya estaba aplicada.
- Una función `stable` dentro de una subconsulta cuyo resultado no se usa NO se ejecuta: Postgres la quita. Para probar una función de validación, llámala directo en el `select`.

Se decidió no tocar el tope de 30 pedidos cada 10 min por IP, que comparte la red Wi-Fi del local: ya estaba documentado como `shortcut:` y la carga actual no lo cruza.

### Arreglos sueltos

- **2026-12-08 Precio y costo del editor de menú:** los campos `type="number"` atados a un número no dejaban borrar el 0 inicial (escribir 100 daba "0100") y tenían flechas de incremento. ARREGLADO.
  - `ItemEditor` guarda precio y costo como texto, con `inputMode="decimal"` y sin flechas. El precio es obligatorio y el costo es opcional: vacío se guarda como 0, que equivale a no tener costo. El margen solo se muestra si hay costo.
  - Se pidió porque hay restaurantes que solo quieren los QR, el plano, las pantallas de cocina y meseros y editar el menú, sin llevar costos.
  - El "Precio extra" de los modificadores tenía el mismo bug: muestra vacío en lugar de 0 y ya no tiene flechas (sigue siendo `type="number"`).
  - Prueba: `src/app/menu/_components/item-editor.test.tsx`. Archivos: `item-editor.tsx` y `modifiers-editor.tsx`.

### 2026-12-09 Fotos de platillos en su bucket y carta pública del restaurante

Diseño en `docs/superpowers/specs/2026-12-09-fotos-platillos-y-carta-publica-design.md`; plan en `docs/superpowers/plans/2026-12-09-fotos-platillos-y-carta-publica.md`.

- **Por qué:** las fotos son lo más importante del menú y antes eran una URL pegada de otro sitio. El dueño también quería un enlace para mostrar solo el menú (redes, Google Maps, QR de la entrada) y ver cómo lo ve la gente.
- **Fotos:** bucket público `platillos` (2 MB, solo JPEG), ruta `{negocio}/{newId()}.jpg`. Solo el dueño del restaurante escribe, y solo en la carpeta de su negocio.
  - `src/lib/menu-photo.ts`: achica en el navegador a 1600 px, JPEG 0.85, con fondo blanco y orientación EXIF. Se eligió JPEG porque Safari en iPhone no siempre codifica WebP desde un canvas.
  - `ItemEditor` sube la foto al guardar, no al elegirla, así que cancelar no deja archivos sueltos.
  - Si guardar falla, borra lo que subió, salvo que el platillo ya apunte a esa foto: `saveMenuItem` escribe el platillo y luego el costo, y la segunda escritura puede fallar sola.
  - Al guardar bien, borra la foto anterior del bucket. Las fotos externas de antes siguen funcionando.
- **Carta:** `/carta/<catalog_token>` con la RPC anon `public_menu`, que es `table_menu` sin mesa ni pago. Los restaurantes no usaban `catalog_token`, y `regenerate_catalog_token()` ya permite cambiarlo.
  - Es solo para ver: sin carrito, pedidos ni llamar al mesero. No aparece en buscadores.
  - Reusa `MenuList` (`readOnly`) y `Thumb`; las miniaturas cargan con `loading="lazy"`.
- **Vista previa:** el botón "Ver mi menú" en `/menu`. En Configuración → Menú público van el enlace, "Copiar enlace", "Ver mi menú" y "Cambiar enlace", que pide confirmar.
- **Bug encontrado en el navegador:** `app-shell.tsx` tenía su propia lista de rutas públicas, así que `/carta` acababa en el login aunque el proxy la dejara pasar. Ahora `isBare` usa `isPublicPath`: una ruta pública nueva se agrega solo en `src/components/comensal/public-path.ts`.
- **Estado:** VIGENTE.
  - La migración `20261209000100_fotos_platillos_y_carta.sql` está aplicada en la nube de pruebas, y `DATABASE.sql` se regeneró.
  - SQL con `rollback`:
    - `public_menu` devuelve JSON para el restaurante QA.
    - Devuelve `null` para un token de boutique, un token inexistente y un negocio vencido.
    - No incluye los platillos agotados, y anon la ejecuta.
    - En Storage, la dueña sube a su carpeta. Se rechazan (42501) la carpeta de otro negocio, la dueña con la boutique activa, el vendedor y un mesero.
  - En el navegador, en vista de celular: la carta abre sin sesión, muestra el detalle del platillo y avisa cuando el enlace no sirve.
  - Vitest 740/740; `tsc` y `eslint` limpios.
  - Revisión independiente (Opus): sin hallazgos críticos; los importantes se arreglaron con prueba.
- **Pendiente:**
  - Probar en el navegador la subida de una foto real con la cuenta de la dueña QA. La contraseña de `qa-dueno-1208` se perdió con el scratchpad de la sesión anterior.
  - Mejoras chicas que se dejaron para después:
    - Anclar `menuPhotoPath` al host de Storage.
    - Bloquear "Cancelar" mientras se guarda.
    - Mensaje en español si el JPEG pasa de 2 MB.
    - Una miniatura de unos 400 px para la lista.
    - Un tope a precio y costo para `numeric(12,2)`.
- **Archivos:**
  - `supabase/migrations/20261209000100_fotos_platillos_y_carta.sql` y `supabase/DATABASE.sql`
  - `src/lib/menu-photo.ts` y `src/lib/restaurant.ts`
  - `src/app/menu/_components/item-editor.tsx` y `src/app/menu/page.tsx`
  - `src/app/carta/`
  - `src/components/comensal/public-menu.tsx`, `menu-app.tsx` y `public-path.ts`
  - `src/components/app-shell.tsx` y `src/components/restaurante/qr.tsx`
  - `src/app/configuracion/_components/resto-menu.tsx`
  - Pruebas `*.test.ts(x)` junto a cada archivo.

### 2026-12-09 Panel "Diseño del menú": marca del restaurante en mesa y carta

Diseño en `docs/superpowers/specs/2026-12-09-diseno-del-menu-design.md`; plan en `docs/superpowers/plans/2026-12-09-diseno-del-menu.md`. Lo implementaron subagentes, con revisión por tarea y revisión final.

- **Por qué:** el usuario quiere que el menú se vea con la marca del restaurante, en la mesa y en la carta. Eligió una paleta libre de 4 colores en vez de un color con fondo claro u oscuro, y un panel con vista previa en vivo.
- **Datos:** `settings.restaurant.design = { cover, palette: { background, card, text, accent } | null }`. La descripción es `welcome`, con un tope de 300 caracteres. La portada se guarda en el bucket `platillos`.
- **SQL (`20261209000200_diseno_menu.sql`):**
  - `menu_design()` es interna y sanea el diseño: solo deja pasar hex `#rrggbb` y una portada `https://` de 500 caracteres o menos.
  - `table_menu`, `public_menu` y `table_order_status` devuelven `design` en el nivel superior; el último devuelve también `logoUrl`.
  - `set_menu_order(p_kind, p_ids)` es solo para el dueño del restaurante y cambia el orden en una sola sentencia. Con un id ajeno o repetido lanza `PT404` y no escribe nada. Al mesero lo frena antes `assert_member()` con "No autorizado".
- **Paleta (`src/lib/menu-palette.ts`):**
  - Contraste WCAG. `paletteErrors` bloquea el guardado si el texto queda por debajo de 4.5:1 sobre el fondo o sobre las tarjetas.
  - `paletteVars` convierte la paleta en las variables del tema y apaga el vidrio.
  - `--gold` (los precios) es el acento ajustado hasta 4.5:1, así que el acento puede ser cualquier color.
  - `parseHex`, `toHex` y `onColor` se mudaron aquí desde `app-shell`.
- **Comensal:**
  - `MenuTheme` escribe las variables en `<html>` y las quita al desmontarse.
  - `MenuHero` es la portada. Va en la bienvenida de la mesa y como `intro` de `MenuList` en la carta. El seguimiento del pedido también toma el tema.
  - Todas las lecturas de `design` llevan `?.`, así que una respuesta sin `design` no rompe la pantalla.
- **Panel `/menu/diseno`:**
  - Tarjetas de marca (logo), portada y descripción, colores (4 selectores, "Usar el tema de la app" y "Personalizar colores"), orden (↑↓, se guarda al mover) y enlace.
  - Vista previa con forma de celular. La paleta va en el `div` del marco, así que no pinta el panel. En el celular, la vista previa va arriba y se puede plegar.
  - `SaveBar` (compartido por Configuración) ya no deja guardar si hay errores. Con eso, `resto-negocio` y `resto-pagos` dejan de poder guardar datos inválidos.
- **Configuración:** la pestaña se llama ahora "Color y menú". Solo tiene el "Color de la app" (`profile.accentColor`) y un enlace al panel. `validateMenuPublico` pasó a ser `validateAppColor`.
- **Estado:** VIGENTE.
  - La migración está aplicada en la nube de pruebas, con pruebas SQL dentro de `rollback`.
  - Vitest 775/775; `tsc` y `eslint` limpios.
  - En el navegador, la carta sin paleta se ve igual que antes, ahora con el hero.
  - La revisión final (Opus) encontró que los colores de estado (éxito, aviso, error) y los precios no se leían con algunas paletas. Ahora `paletteVars` los deriva con `legible()`, que acerca cada color al texto hasta 4.5:1 contra el fondo y contra las tarjetas.
  - En la misma ronda se arregló lo siguiente:
    - La vista previa sin paleta usa el tema oscuro, igual que el comensal.
    - `MenuTheme` restaura el `color-scheme` anterior.
    - El panel muestra "Reintentar" si falla la carga.
    - Una paleta guardada mal formada se ignora al cargar.
    - Las flechas de orden se bloquean mientras se guarda.
    - El marco de la vista previa cabe en laptops.
  - **Navegador, con paleta guardada (2026-12-09):** con el OK del usuario se escribió fuera de `rollback` un `design` temporal en `settings.restaurant` de QA Restaurante: fondo `#fff7ed`, tarjetas `#ffffff`, texto `#1c1917` y acento `#ea580c`. Después se quitó, y el valor quedó idéntico al respaldo.
    - Las 3 RPC devolvieron la paleta.
    - En vista de celular y sin sesión, la carta, la bienvenida de la mesa (botón naranja con texto negro) y el seguimiento de `A-1` (paso hecho en verde, paso actual en naranja ajustado) tomaron la paleta y se leen bien. No hubo errores en la consola.
- **Pendiente:**
  - Probar en el navegador el panel `/menu/diseno` (guardar, orden y portada). Hace falta la sesión de la dueña QA.
  - Los menores diferidos están en el ledger de la ejecución. Los principales:
    - `cardinality()` en lugar de `array_length` en `set_menu_order`. No se editó porque la migración ya está aplicada.
    - Pasar las pruebas SQL de la migración a `scripts/db-test.mjs`.
    - Pruebas de la ruta de portada del panel y de "Usar el tema"/"Personalizar".
    - El parpadeo del tema por defecto mientras carga el menú.
- **Archivos:**
  - `supabase/migrations/20261209000200_diseno_menu.sql` y `supabase/DATABASE.sql`
  - `src/lib/menu-palette.ts` y `src/lib/restaurant.ts`
  - `src/components/app-shell.tsx`
  - `src/components/comensal/`: `menu-theme.tsx`, `hero.tsx`, `menu-app.tsx`, `public-menu.tsx` y `order-tracker.tsx`
  - `src/app/menu/diseno/`
  - `src/app/menu/page.tsx`
  - `src/app/configuracion/`: `_components/resto-menu.tsx`, `_components/resto.ts`, `_components/fields.tsx` y `page.tsx`
  - Pruebas `*.test.ts(x)` junto a cada archivo.

### 2026-12-16

- **Orca reemplazada por Herdr:** lo pidió el usuario. Cambian las reglas de orquestación y de navegador; las entradas anteriores que citan Orca son historia. Vigente. Archivo: `CLAUDE.md`.
- **Costos en $0 al cobrar o cambiar el estado de un pedido:** `add_payment` y `set_order_status` devuelven la fila de `orders`, sin costos, y el store la aplicaba sin conservar los cargados. `applyOrderRow` los conserva en las RPC y en los eventos en vivo. ARREGLADO. Archivos: `src/lib/store.ts`, `src/lib/store.test.ts`.
- **`Suite-ERP` es producción:** las notas anteriores que dicen "nube de pruebas" se refieren a él. A esta fecha tiene aplicadas las 28 migraciones del repo y las 4 Edge Functions al día. `ERP_Practicas` es otro proyecto, con otro esquema: no le apliques estas migraciones. Vigente.
- **Cuentas QA en producción:** `qa-dueno-1208` y `qa-vendedor-1208` usan buzones públicos de Mailinator y este repo es público. BLOQUEADAS con `auth.users.banned_until` y sin sesiones (se deshace poniéndolo en `null`); no se borró nada. PENDIENTE: cambiar los códigos de invitación QA.

### Atajos conocidos (`shortcut:` en el código)

- Zona horaria fija de México en `owner_overview` y en las métricas del restaurante.
- El PDF del catálogo llega a lo más a 300 productos y 35 MB de fotos.
- El cron del PDF recorre los negocios uno por uno.
- El límite por IP cuenta solo lo que se creó.
- No se fija el host de las URL de imagen del catálogo.
- El vendedor ve el enlace público del catálogo.
- El tiempo de un pedido mixto se suma completo a cada estación.

### Pendientes abiertos

- El cron de `catalogo-pdf` de punta a punta: hace falta el secreto `CATALOG_CRON_SECRET`.
- Las 3 pruebas SQL de `scripts/` y `db:test` / `db:flows` con los cambios de esta rama: piden Supabase local o la llave `service_role`.
- Las pruebas que faltan del punto 6.
- La prueba en el navegador de la subida de fotos con la dueña QA (ver la entrada del 2026-12-09).
- La prueba en el navegador del panel "Diseño del menú" con la sesión de la dueña QA. Las pantallas del comensal con paleta ya se verificaron (ver la entrada del 2026-12-09).
- Las partes de la auditoría que no se leyeron a fondo: pantallas de boutique (POS, inventario, pedidos, mayoreo), admin, login, la app del catálogo, `metrics.ts` y `scripts/`.
