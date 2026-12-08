# Boutique ERP

ERP en la nube para **boutiques y restaurantes**. Una sola app y una sola base de Supabase atienden a muchos negocios: cada negocio tiene su equipo, su configuración y sus datos, y la seguridad por filas (RLS) impide que uno vea datos de otro. Una misma persona puede ser dueña de varios negocios y cambiar entre ellos.

Cada negocio tiene un **giro**, que se elige al crearlo y no se puede cambiar después:

- **Boutique / tienda:** pedidos multicanal, punto de venta, inventario por talla y sucursal, mayoreo con cotizaciones y notas imprimibles (opcional), catálogo en PDF y catálogo público con carrito, clientes, finanzas y reportes.
- **Restaurante / cafetería:** mesas con QR, menú con modificadores, pedidos desde la mesa, caja, cocina, mesas en vivo, finanzas y reportes.

Nada del negocio está fijo en el código: nombre, logotipo, sucursales, categorías, tallas, canales, métodos de pago, menú y niveles de mayoreo se definen en **Configuración** y en los módulos del dueño.

El esquema completo (tablas, políticas RLS y funciones) vive en [`supabase/migrations/`](supabase/migrations), que es la fuente de verdad. [`supabase/DATABASE.sql`](supabase/DATABASE.sql) junta todas las migraciones en un solo archivo; se regenera con `pnpm db:sql`.

## Montarlo

Requisitos: Node 22+, [pnpm](https://pnpm.io) y una cuenta de [Supabase](https://supabase.com).

1. **Crea un proyecto de Supabase** y copia la URL y la llave publicable (*Project Settings → API*).
2. **Aplica las migraciones:** todas las de [`supabase/migrations/`](supabase/migrations), en orden (el nombre de cada archivo empieza con su fecha).

   Con la CLI de Supabase: `pnpm exec supabase link --project-ref <ref>` y `pnpm exec supabase db push`. También puedes pegar cada archivo en el *SQL Editor*, uno por uno y en el mismo orden. Los buckets de logotipos, fotos de producto y catálogos los crean las migraciones; no hay que crearlos a mano.
3. **Despliega las Edge Functions** (validan el código de invitación, reciben los pedidos de mesa y las solicitudes del catálogo, y generan el PDF del catálogo; son públicas o comprueban la sesión ellas mismas, por eso van sin verificar JWT):

   ```bash
   pnpm exec supabase functions deploy invite-lookup --no-verify-jwt
   pnpm exec supabase functions deploy table-order --no-verify-jwt
   pnpm exec supabase functions deploy catalogo-solicitud --no-verify-jwt
   pnpm exec supabase functions deploy catalogo-pdf --no-verify-jwt
   ```

   `catalogo-solicitud` recibe los carritos del catálogo público y `catalogo-pdf` genera los PDF del catálogo; sus secretos y el cron del PDF están en [Catálogo de boutique](#catálogo-de-boutique).
4. **Variables de entorno:** copia `.env.example` a `.env.local` y llena los valores.

   | Variable | Qué es |
   |---|---|
   | `NEXT_PUBLIC_SUPABASE_URL` | URL del proyecto |
   | `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | llave publicable (anon) del proyecto |
   | `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | llave del sitio de Turnstile para el catálogo público; sin ella el catálogo no puede enviar solicitudes. El login no lleva captcha |

5. **Autenticación:** en *Authentication → Providers → Email* deja activo el registro con correo. *Confirm email* solo debe estar apagado mientras no tengas SMTP propio (el de Supabase tiene un límite muy bajo de correos); en cuanto configures tu SMTP, actívalo.
6. **Arranca la app:**

   ```bash
   pnpm install
   pnpm dev            # http://localhost:3000
   ```

7. **Nombra al administrador de la plataforma.** Cada negocio nuevo espera a que el administrador lo acepte (ver [Alta de negocios](#alta-de-negocios)). Crea tu cuenta en la app y después, en el *SQL Editor*:

   ```sql
   insert into public.platform_admins (user_id)
   select id from auth.users where email = '<tu-correo>';
   ```

   Al iniciar sesión, el administrador entra directo a `/admin`.

## Catálogo de boutique

La migración `20261105000100_catalogo.sql` agrega el catálogo en PDF y el catálogo público con carrito. Crea los buckets `productos` (fotos, público) y `catalogos` (PDF, privado) y activa las extensiones `pg_cron`, `pg_net` y Vault. Hay dos pasos manuales, porque sus valores no van en el repositorio:

1. **Turnstile en la función `catalogo-solicitud`.** Verifica el captcha en el servidor con el secreto `TURNSTILE_SECRET`.

   ```bash
   pnpm exec supabase secrets set TURNSTILE_SECRET=<secreto-del-widget>       # remoto
   ```

   En local, sin cuenta de Cloudflare, usa las llaves de prueba: secreto `1x0000000000000000000000000000000AA` (siempre aprueba; `2x0000000000000000000000000000000AA` siempre rechaza) y, en el navegador, la llave del sitio `1x00000000000000000000AA` (token de prueba: `XXXX.DUMMY.TOKEN.XXXX`). Pásalo al servir la función con `pnpm exec supabase functions serve --env-file <archivo>`; una función nueva solo aparece en el runtime local al arrancarlo (`supabase stop && supabase start`, o `functions serve`).

2. **Cron del PDF (cada 10 minutos).** El job `catalogo-pdf` hace `POST {"mode":"cron"}` a la Edge Function `catalogo-pdf` con `Authorization: Bearer <secreto>`. La URL y el secreto se leen de Vault; créalos una vez por proyecto, desde el *SQL Editor* (o `psql` en local), con un secreto aleatorio propio:

   ```sql
   select vault.create_secret('https://<ref>.supabase.co/functions/v1/catalogo-pdf', 'catalog_cron_url');
   select vault.create_secret('<secreto-aleatorio>', 'catalog_cron_secret');
   -- local: la URL es http://kong:8000/functions/v1/catalogo-pdf (el cron corre dentro del contenedor de la base)
   ```

   Sin estos dos secretos el job avisa con un `warning` y no hace nada.

3. **Función `catalogo-pdf` (PDF de menudeo y mayoreo).** Genera `catalogos/{negocio}/{menudeo|mayoreo}.pdf` con `pdf-lib` y guarda su fila en `catalogs`. Tiene dos entradas, ambas con `verify_jwt = false` porque ella misma comprueba la autenticación:
   - **Cron:** `POST {"mode":"cron"}` con `Authorization: Bearer <CATALOG_CRON_SECRET>`. El secreto debe ser **el mismo** que `catalog_cron_secret` de Vault (paso 2), de al menos 16 caracteres; sin él el modo cron responde 401. Recorre las boutique activas y regenera solo el PDF cuya huella cambió (`catalog_fingerprint` + el enlace del QR, así que regenerar el link también regenera el PDF).
   - **Usuario:** `POST {"kind":"menudeo"|"mayoreo"}` con el JWT de un dueño o encargado (botón *Catálogo* de Inventario). El negocio sale del JWT, no del cuerpo; devuelve una URL firmada de 60 s.

   Secretos de la función (nunca en archivos rastreados por git):

   | Variable | Para qué |
   |---|---|
   | `CATALOG_CRON_SECRET` | Bearer que acepta el modo cron; igual al `catalog_cron_secret` de Vault |
   | `SITE_URL` | Dirección pública de la app (`https://tu-dominio.com`, sin ruta): arma el link y el QR de la portada (`{SITE_URL}/c/{token}`). Sin ella el PDF sale sin QR |

   ```bash
   # producción
   openssl rand -hex 32                      # genera el secreto; úsalo aquí y en Vault
   pnpm exec supabase secrets set CATALOG_CRON_SECRET=<secreto> SITE_URL=https://<tu-dominio>
   ```

   En local, ponlos en `supabase/functions/.env` (lo ignora git por el patrón `.env*`):

   ```bash
   CATALOG_CRON_SECRET=<el mismo valor que catalog_cron_secret en el Vault local>
   SITE_URL=http://localhost:3000
   ```

   y sírvela con `pnpm exec supabase functions serve --env-file supabase/functions/.env`. En local el runtime solo ve una función nueva al reiniciar (`supabase stop && supabase start`) o con `functions serve`. El PDF se limita a 300 productos y 35 MB de fotos; lo que sobre se omite y queda en el log de la función.

## Alta de negocios

1. Abre la app, elige **Crear cuenta** y escribe tu nombre, tu correo y una contraseña. La cuenta nace sin negocio y entra a **Mis negocios** (`/negocios`).
2. En **Nuevo negocio** escribe el nombre y elige el giro: *Boutique / tienda* o *Restaurante / cafetería*. En restaurante también indicas cuántas mesas tienes. Quien crea el negocio queda como su **dueño**.
3. El negocio queda **en revisión** hasta que el administrador lo acepte en `/admin`; mientras tanto, Mis negocios muestra el aviso de espera. Cada cuenta puede tener a lo más 3 negocios en revisión. Rechazar no borra nada: el negocio se puede aceptar después.
4. Al aceptarlo empieza el periodo de prueba. El negocio ya trae una configuración neutra según su giro, que la base sembró al crearlo:
   - **Boutique:** una sucursal principal (con punto de venta y a cargo de mayoreo y pedidos en línea), categorías y presets de tallas comunes, canales, paqueterías y comisiones de pago. El mayoreo empieza desactivado.
   - **Restaurante:** las mesas que indicaste y la configuración base del restaurante, sin el catálogo de ropa, el mayoreo ni los canales de envío.
5. Entra a **Configuración** y deja el negocio a tu medida.

## Membresía y cobro

- Hay un solo plan con todos los módulos. Cada negocio pasa por **en revisión → prueba → activa → gracia** (3 días después del vencimiento) y, si no se paga, queda **bloqueado**.
- Un negocio bloqueado, suspendido o rechazado no ve sus datos: la base niega todo salvo el perfil propio y la membresía, y la app muestra la pantalla de pago o de espera. Nada se borra.
- El cobro es manual. El dueño ve el monto y los datos de depósito en **Mis negocios → Membresías** y en **Configuración → Membresía**, transfiere y avisa. El administrador registra el pago en `/admin` y el vencimiento se actualiza.
- La mensualidad, el pago de alta y los datos de cobro (banco, CLABE, titular, WhatsApp) viven en la base; solo el administrador los edita, desde `/admin`.

## Invitar al equipo

1. En **Equipo** el dueño ve el **código de invitación** de su negocio (8 caracteres). Puede renovarlo cuando quiera; el anterior deja de funcionar.
2. Quien va a colaborar elige **Tengo un código**, escribe el código y crea su cuenta. La pantalla le muestra el nombre del negocio antes de enviar.
3. La cuenta nueva queda **pendiente** y no ve datos hasta que el dueño la apruebe en **Equipo**, donde le asigna un rol. Los roles dependen del giro:

   **Boutique** (el dueño también asigna la sucursal):
   - **Dueño:** todo su negocio, incluidos costos, utilidades, finanzas, reportes, equipo y configuración.
   - **Vendedor:** opera ventas, clientes y cotizaciones, sin ver costos ni finanzas. En el punto de venta solo cobra en su sucursal asignada.
   - **Encargado:** lo mismo que el vendedor y además mueve inventario (entradas, ajustes, conteos y traspasos) en cualquier sucursal, cancela pedidos y gestiona el catálogo y sus solicitudes.

   **Restaurante** (cada rol solo ve su pantalla):
   - **Dueño:** todo el restaurante: panel, caja, mesas en vivo, cocina, menú, mesas, finanzas, reportes, equipo y configuración.
   - **Cajero:** **Caja**: confirma los pagos y cancela pedidos.
   - **Mesero:** **Mesas en vivo**: atiende a las mesas que lo llaman, lleva la terminal a la mesa y entrega los pedidos terminados.
   - **Cocina:** **Cocina**: prepara los pedidos pagados.

   En los dos giros, **Pendiente** no tiene acceso.

## Qué se configura en Configuración

Solo el dueño la ve; los cambios aplican a todo el equipo y cada pestaña se guarda por separado.

**Boutique:**

- **Negocio:** nombre, datos de contacto, logotipo, color de acento, pie del ticket y prefijos de folio (pedidos y cotizaciones; el contador es independiente por negocio).
- **Sucursales:** alta, edición y archivo de sucursales. Cada una puede tener punto de venta y una sola surte mayoreo y pedidos en línea.
- **Catálogo:** categorías, presets de tallas y curva de reparto de tallas para paquetes.
- **Ventas:** canales activos, paqueterías y comisión por método de pago.
- **Mayoreo:** activar el módulo, niveles de precio por piezas, anticipo, envío, vigencia, paquetes y datos de depósito.
- **Membresía:** estado, vencimiento y cómo pagar.

**Restaurante:**

- **Negocio:** nombre, teléfono, ciudad y dirección.
- **Pagos:** métodos que acepta (efectivo, tarjeta y transferencia), si el mesero lleva terminal a la mesa (si no, a quien elige tarjeta se le pide pasar a caja) y la CLABE y el banco para transferencias.
- **Menú público:** cómo ve el comensal el menú al escanear el QR: color y mensaje de bienvenida.
- **Membresía:** estado, vencimiento y cómo pagar.

## Módulos

### Boutique

| Módulo | Para qué sirve |
|---|---|
| Panel general | ventas, utilidad y margen del periodo contra el anterior; canales, tallas por agotarse y por atender |
| Pedidos | captura de pedidos de cualquier canal, pagos, estados y envío |
| Punto de venta | cobro en mostrador, ticket y corte de caja por sucursal |
| Inventario | matriz color × talla por sucursal, entradas, traspasos, ajustes, kardex, reabasto, ficha y foto de cada producto, y PDF del catálogo (menudeo y mayoreo) |
| Mayoreo | cotizaciones, notas, conversión en pedido apartado y solicitudes del catálogo público (solo si el negocio lo activa) |
| Clientes | directorio con ficha e historial de compras |
| Finanzas | estado de resultados, gastos, punto de equilibrio y cuentas por cobrar (dueño) |
| Reportes | rentabilidad por canal y producto, curva real de tallas (dueño) |
| Equipo | aprobación de colaboradores, roles, sucursales y código de invitación (dueño) |
| Configuración | lo descrito arriba (dueño) |

**Catálogo público** (`/c/{token}`, o `/c/{token}?tipo=mayoreo`): el cliente arma un carrito y envía una solicitud. El dueño o el encargado la revisa en Mayoreo, marca qué piezas hay y la convierte en cotización (en borrador) con los precios vigentes. El cliente sigue su solicitud en `/c/{token}/solicitud/{seguimiento}`.

### Restaurante

| Módulo | Para qué sirve | Quién lo ve |
|---|---|---|
| Panel general | pedidos en curso en tiempo real, ventas por hora y lo más pedido del día | dueño |
| Caja | cobro de los pedidos por pagar, confirmación de transferencias y cancelaciones | dueño, cajero |
| Mesas en vivo | plano del salón (o lista) con el estado de cada mesa, llamadas de los comensales y tareas del mesero: atender, llevar terminal y entregar; aviso con sonido y vibración | dueño, mesero |
| Cocina | cola de pedidos pagados: empezar a preparar y terminar | dueño, cocina |
| Menú | platillos, categorías, modificadores y disponibilidad | dueño |
| Mesas y QR | alta de mesas, hoja imprimible con sus QR y plano del salón por área: acomodar las mesas en su lugar real, cambiar su forma y agregar más | dueño |
| Finanzas, Reportes, Equipo y Configuración | lo mismo que en boutique, con los datos del restaurante | dueño |

**Pedido de mesa, de principio a fin:**

1. El comensal escanea el QR de su mesa, abre el menú en `/m/{token}`, arma su pedido y elige cómo pagar (efectivo, tarjeta o transferencia). El pedido entra por la Edge Function `table-order` y el comensal sigue su estado en `/m/{token}/pedido/{seguimiento}`.
2. **Por pagar:** la caja confirma el pago. Con transferencia, el comensal puede marcar «ya transferí» y la caja revisa el depósito antes de cobrar; con tarjeta en la mesa, el mesero lleva la terminal y confirma.
3. **Pagado → En preparación → Terminado:** cocina solo recibe pedidos con el pago confirmado.
4. **Entregado:** el mesero lleva el pedido terminado a la mesa. Un pedido que no se pagó lo cancela la caja.

**Llamar al mesero:** desde el menú o desde la pantalla de su pedido, el comensal toca **Mesero** y, si quiere, deja un motivo (pedir algo más, una duda o ayuda con el pago) y una nota corta; sin motivo, la llamada es general. La mesa parpadea en el plano de Mesas en vivo y la llamada encabeza las tareas del mesero hasta que toca **Atendido**. Cada mesa tiene a lo más una llamada abierta y, después de atendida, espera 30 segundos para volver a llamar.

### Mis negocios y administración

| Pantalla | Para qué sirve | Quién la ve |
|---|---|---|
| Mis negocios (`/negocios`) | ventas por negocio de los últimos 6 meses, participación del mes, entrar a cada negocio y dar de alta uno nuevo | dueño |
| Finanzas y Reportes de Mis negocios | ingresos contra gastos, gastos por categoría, indicadores, hora pico, métodos de pago y lo más vendido, sumando todos sus negocios | dueño |
| Membresías | estado, próximo pago y datos para pagar de cada negocio | dueño |
| Administración (`/admin`) | negocios de todos los giros: aceptar o rechazar altas, registrar pagos, suspender, y editar precios y datos de cobro | administrador de la plataforma |

## Estructura

- `supabase/migrations/`: esquema, seguridad (RLS y funciones), operaciones y almacenamiento; son la fuente de verdad. `supabase/DATABASE.sql` las junta en un solo archivo (`pnpm db:sql`).
- `supabase/functions/`: Edge Functions `invite-lookup`, `table-order`, `catalogo-solicitud` y `catalogo-pdf`.
- `src/lib/`: tipos (`types.ts`), store con Supabase y tiempo real (`store.ts`), menú y rutas por giro y rol (`access.ts`), configuración por negocio (`settings.ts`, `branches.ts`, `wholesale.ts`), variantes de producto (`variants.ts`), cálculos financieros (`metrics.ts`), constantes (`constants.ts`) y cliente de Supabase (`supabase/`).
- `src/app/`: una ruta por módulo:
  - boutique: `pedidos`, `pos`, `inventario`, `mayoreo`, `clientes`
  - restaurante: `caja`, `mesas-en-vivo`, `cocina`, `menu`, `mesas`
  - compartidas: `finanzas`, `reportes`, `equipo`, `configuracion`
  - del dueño y de la plataforma: `negocios`, `admin`
  - públicas: `m/[token]` (menú del comensal), `c/[token]` (catálogo) y `login`
- `src/components/`: shell de la app, marca, gráficas, documento de venta, selectores de producto y cliente, y las piezas de `restaurante/`, `comensal/` y `catalogo/`.
- `src/proxy.ts`: protege las rutas, renueva la sesión de Supabase y pone la CSP con nonce por petición.
- `scripts/`: pruebas de la base, prueba de humo, datos de demo y revisión de lo que se ve desde internet.

Stack: Next.js 16, React 19, Tailwind 4, shadcn/ui, Recharts, Zustand y Supabase.

## Pruebas

Pruebas unitarias (no necesitan base):

```bash
pnpm test
```

Contra un Supabase **local** (requiere Docker):

```bash
pnpm exec supabase start
pnpm exec supabase db reset    # aplica supabase/migrations
pnpm db:test                   # aislamiento entre negocios, folios, roles, membresías y logotipos (borra lo que crea)
pnpm db:flows                  # ventas, pagos, cancelaciones, kardex, traspasos, conteos, cotizaciones y más (borra lo que crea)
```

Pruebas SQL de la auditoría, de las mesas y del plano con llamadas al mesero. Corren dentro de `BEGIN … ROLLBACK`, así que no dejan datos, e imprimen PASS/FAIL por caso. El contenedor se llama `supabase_db_<project_id>`, según `supabase/config.toml`:

```bash
docker exec -i supabase_db_clotinghluiggi psql -U postgres -v ON_ERROR_STOP=0 < scripts/auditoria-pendientes.sql
docker exec -i supabase_db_clotinghluiggi psql -U postgres -v ON_ERROR_STOP=0 < scripts/mesas-rls.sql
docker exec -i supabase_db_clotinghluiggi psql -U postgres -v ON_ERROR_STOP=0 < scripts/mapa-y-llamadas.sql
```

Prueba de humo en Chromium (con `pnpm dev` corriendo y `.env.local` apuntando a un Supabase de pruebas; da de alta un negocio nuevo y recorre las rutas; usa `/usr/bin/chromium`, cambia la ruta con `CHROMIUM=`):

```bash
pnpm smoke                     # capturas en ./.smoke
```

Revisión de lo que ve internet en un despliegue. No crea cuentas ni datos, y sale con código 1 si algo falla:

```bash
node scripts/check-public.mjs https://<tu-dominio>
```

## Datos de demo

Dos negocios ficticios de la misma dueña para grabar demos:

- **Boutique Marea:** 2 sucursales, 13 productos, ~320 pedidos de los últimos 3 meses, clientes, cotizaciones de mayoreo y gastos.
- **Terraza Marea** (restaurante): mesas, menú, personal, pedidos de mesa (algunos en curso) y gastos.

Solo corre contra el Supabase **local** y no se puede repetir sin `db reset`:

```bash
pnpm exec supabase db reset && pnpm db:demo
```

Todas las cuentas usan la contraseña `Prueba123!`:

| Cuenta | Rol |
|---|---|
| `demo@boutique.test` | dueña de los dos negocios |
| `karla@boutique.test` | vendedora de Boutique Marea (Plaza Andares) |
| `luis@terraza.test` | mesero de Terraza Marea |
| `sofia@terraza.test` | cajera de Terraza Marea |
| `jorge@terraza.test` | cocina de Terraza Marea |

Al terminar, el script imprime el enlace al menú del comensal de la Mesa 4. La app debe apuntar al Supabase local: `NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321` y la `PUBLISHABLE_KEY` que muestra `pnpm exec supabase status`.
