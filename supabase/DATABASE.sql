-- =============================================================================
-- Suite ERP · creación completa de la base de datos
-- =============================================================================
-- Todas las migraciones de supabase/migrations/, en orden, cada una en su propia
-- transacción (igual que `supabase db push`). Las migraciones son la fuente de verdad:
-- no edites este archivo a mano; regenéralo con `pnpm db:sql` al agregar una migración.
--
-- Requiere un proyecto de Supabase vacío (esquemas auth y storage, roles anon,
-- authenticated y service_role). Uso:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/DATABASE.sql
-- o pégalo completo en el SQL Editor de Supabase.
-- =============================================================================


-- -----------------------------------------------------------------------------
-- 20261019000100_esquema.sql
-- -----------------------------------------------------------------------------
begin;

-- Boutique ERP · 1/4 · Esquema multi-negocio: negocios, usuarios, sucursales, catálogo, inventario,
-- ventas, mayoreo y gastos. Cada fila de datos pertenece a un negocio (business_id).

-- ---------------------------------------------------------------------------
-- Negocios y usuarios
-- ---------------------------------------------------------------------------
create type public.app_role as enum ('dueno', 'vendedor', 'pendiente');

-- Código de invitación: 8 caracteres [A-Z2-9] sin repetirse entre negocios.
create or replace function public.generate_invite_code() returns text
language plpgsql volatile set search_path = public as $$
declare
  alphabet constant text := 'ABCDEFGHIJKLMNOPQRSTUVWXYZ23456789';
  idx constant int[] := array[0, 1, 2, 3, 4, 5, 7, 9]; -- evita los bytes fijos de la versión del uuid
  bytes bytea;
  v_code text;
  i int;
begin
  perform pg_advisory_xact_lock(hashtext('erp_invite_code'));
  loop
    bytes := uuid_send(gen_random_uuid());
    v_code := '';
    foreach i in array idx loop
      v_code := v_code || substr(alphabet, get_byte(bytes, i) % 34 + 1, 1);
    end loop;
    exit when not exists (select 1 from public.businesses where invite_code = v_code);
  end loop;
  return v_code;
end;
$$;

create table public.businesses (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  invite_code text not null unique default public.generate_invite_code(),
  order_prefix text not null default 'V-',
  quote_prefix text not null default 'COT-',
  next_order_folio int not null default 1001,
  next_quote_folio int not null default 1,
  created_at timestamptz not null default now()
);

-- La llave foránea de `branch` se agrega al crear `branches`.
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  name text not null default '',
  email text,
  role public.app_role not null default 'pendiente',
  branch text,
  created_at timestamptz not null default now()
);
create index profiles_business_idx on public.profiles (business_id);

-- Negocio del usuario en sesión: base de las políticas y del default de business_id.
create or replace function public.current_business_id() returns uuid
language sql stable security definer set search_path = public as $$
  select business_id from public.profiles where id = auth.uid()
$$;

create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select role in ('dueno', 'vendedor') from public.profiles where id = auth.uid()), false)
$$;

create or replace function public.is_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select role = 'dueno' from public.profiles where id = auth.uid()), false)
$$;

-- ---------------------------------------------------------------------------
-- Sucursales
-- ---------------------------------------------------------------------------
create table public.branches (
  id text primary key default gen_random_uuid()::text,
  business_id uuid not null default public.current_business_id() references public.businesses (id) on delete cascade,
  name text not null,
  short text not null,
  address text not null default '',
  pos boolean not null default true,
  is_warehouse boolean not null default false,
  active boolean not null default true,
  sort int not null default 0,
  created_at timestamptz not null default now()
);
create index branches_business_idx on public.branches (business_id);
-- Solo una sucursal por negocio surte mayoreo y pedidos en línea.
create unique index branches_one_warehouse_idx on public.branches (business_id) where is_warehouse;

alter table public.profiles
  add constraint profiles_branch_fkey foreign key (branch) references public.branches (id) on delete set null;

-- ---------------------------------------------------------------------------
-- Catálogo e inventario
-- ---------------------------------------------------------------------------
create table public.products (
  id text primary key default gen_random_uuid()::text,
  business_id uuid not null default public.current_business_id() references public.businesses (id) on delete cascade,
  sku text not null,
  name text not null,
  brand text not null default '',
  category text not null,
  cost numeric(12, 2) not null default 0,
  price numeric(12, 2) not null check (price >= 0),
  sizes text[] not null,
  colors jsonb not null default '[]',
  min_stock int not null default 2,
  active boolean not null default true,
  woo_id bigint,
  image_url text,
  created_at timestamptz not null default now(),
  unique (business_id, woo_id)
);
create index products_business_idx on public.products (business_id);

-- Existencia por variante (producto|color|talla) y sucursal.
create table public.stock (
  variant_key text not null,
  business_id uuid not null default public.current_business_id() references public.businesses (id) on delete cascade,
  product_id text not null references public.products (id) on delete cascade,
  branch text not null references public.branches (id) on delete cascade,
  qty int not null default 0 check (qty >= 0),
  primary key (variant_key, branch)
);
create index stock_product_idx on public.stock (product_id);
create index stock_business_idx on public.stock (business_id);

-- Kardex: cada entrada, venta, traspaso, ajuste o cancelación.
create table public.movements (
  id text primary key default gen_random_uuid()::text,
  business_id uuid not null default public.current_business_id() references public.businesses (id) on delete cascade,
  date timestamptz not null default now(),
  type text not null check (type in ('entrada', 'venta', 'ajuste', 'traspaso', 'cancelacion')),
  product_id text not null references public.products (id) on delete cascade,
  variant_key text not null,
  branch text not null references public.branches (id),
  qty int not null,
  ref text,
  note text,
  user_id uuid default auth.uid()
);
create index movements_business_date_idx on public.movements (business_id, date desc);
create index movements_product_idx on public.movements (product_id);

-- Crea las filas de existencia en 0 para cada color × talla × sucursal del negocio del producto.
create or replace function public.ensure_stock_rows() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.stock (variant_key, business_id, product_id, branch, qty)
  select new.id || '|' || (c ->> 'name') || '|' || s, new.business_id, new.id, b.id, 0
  from jsonb_array_elements(new.colors) c, unnest(new.sizes) s,
       (select id from public.branches where business_id = new.business_id) b
  on conflict do nothing;
  return new;
end;
$$;

create trigger products_stock_rows
  after insert or update of colors, sizes on public.products
  for each row execute function public.ensure_stock_rows();

-- Una sucursal nueva arranca con existencia 0 de todas las variantes del negocio.
create or replace function public.ensure_branch_stock_rows() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.stock (variant_key, business_id, product_id, branch, qty)
  select p.id || '|' || (c ->> 'name') || '|' || s, p.business_id, p.id, new.id, 0
  from public.products p, jsonb_array_elements(p.colors) c, unnest(p.sizes) s
  where p.business_id = new.business_id
  on conflict do nothing;
  return new;
end;
$$;

create trigger branches_stock_rows
  after insert on public.branches
  for each row execute function public.ensure_branch_stock_rows();

-- ---------------------------------------------------------------------------
-- Clientes, pedidos, cotizaciones, gastos y configuración
-- ---------------------------------------------------------------------------
create table public.customers (
  id text primary key default gen_random_uuid()::text,
  business_id uuid not null default public.current_business_id() references public.businesses (id) on delete cascade,
  name text not null,
  business text,
  phone text not null,
  city text not null default '',
  state text not null default '',
  type text not null default 'menudeo' check (type in ('menudeo', 'mayorista', 'distribuidor')),
  instagram text,
  rfc text,
  email text,
  since timestamptz not null default now(),
  notes text
);
create index customers_business_idx on public.customers (business_id);

-- Los folios salen de businesses (next_order_folio / next_quote_folio) y se repiten entre negocios.
create table public.orders (
  id text primary key default gen_random_uuid()::text,
  business_id uuid not null default public.current_business_id() references public.businesses (id) on delete cascade,
  folio text not null,
  date timestamptz not null default now(),
  channel text not null check (channel in ('tienda', 'web', 'whatsapp', 'instagram', 'mayoreo')),
  customer_id text references public.customers (id) on delete set null,
  customer_name text not null,
  branch text not null references public.branches (id),
  items jsonb not null,
  subtotal numeric(12, 2) not null,
  discount numeric(12, 2) not null default 0,
  shipping numeric(12, 2) not null default 0,
  total numeric(12, 2) not null,
  payments jsonb not null default '[]',
  status text not null check (status in ('pendiente', 'apartado', 'pagado', 'enviado', 'entregado', 'cancelado')),
  shipping_info jsonb,
  notes text,
  quote_id text,
  tier_id text,
  seller text,
  created_by uuid default auth.uid(),
  unique (business_id, folio)
);
create index orders_business_date_idx on public.orders (business_id, date desc);
create index orders_customer_idx on public.orders (customer_id);

create table public.quotes (
  id text primary key default gen_random_uuid()::text,
  business_id uuid not null default public.current_business_id() references public.businesses (id) on delete cascade,
  folio text not null,
  date timestamptz not null default now(),
  valid_until timestamptz not null,
  customer_id text not null references public.customers (id),
  customer_name text not null,
  items jsonb not null,
  tier_id text not null,
  subtotal_list numeric(12, 2) not null,
  discount numeric(12, 2) not null,
  subtotal numeric(12, 2) not null,
  shipping numeric(12, 2) not null,
  total numeric(12, 2) not null,
  deposit_pct numeric(4, 3) not null,
  status text not null check (status in ('borrador', 'enviada', 'aceptada', 'convertida', 'rechazada')),
  notes text,
  order_id text references public.orders (id),
  unique (business_id, folio)
);
create index quotes_business_idx on public.quotes (business_id);

create table public.expenses (
  id text primary key default gen_random_uuid()::text,
  business_id uuid not null default public.current_business_id() references public.businesses (id) on delete cascade,
  date timestamptz not null default now(),
  category text not null check (category in ('renta', 'nomina', 'publicidad', 'envios', 'servicios', 'empaque', 'software', 'otros')),
  description text not null,
  amount numeric(12, 2) not null check (amount > 0),
  branch text references public.branches (id),
  method text not null
);
create index expenses_business_date_idx on public.expenses (business_id, date desc);

create table public.settings (
  business_id uuid not null default public.current_business_id() references public.businesses (id) on delete cascade,
  key text not null,
  value jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (business_id, key)
);

-- ---------------------------------------------------------------------------
-- Alta de negocios y usuarios
-- ---------------------------------------------------------------------------

-- Configuración inicial de un negocio nuevo: valores neutros y una sucursal principal.
create or replace function public.seed_business_defaults(p_business uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into public.branches (business_id, name, short, pos, is_warehouse, sort)
  select p_business, 'Sucursal principal', 'Principal', true, true, 0
  where not exists (select 1 from public.branches where business_id = p_business);

  insert into public.settings (business_id, key, value) values
    (p_business, 'profile', '{
      "legalName": "", "phone": "", "email": "", "instagram": "", "web": "", "city": "", "address": "",
      "ticketFooter": "¡Gracias por tu compra!", "logoUrl": null, "accentColor": null
    }'::jsonb),
    (p_business, 'catalog', '{
      "categories": ["Blusas", "Camisas", "Playeras", "Polos", "Pantalones", "Jeans", "Vestidos", "Faldas", "Shorts", "Chamarras y suéteres", "Accesorios"],
      "sizePresets": [
        { "name": "Ropa S–XL", "sizes": ["S", "M", "L", "XL"] },
        { "name": "Ropa XS–XXL", "sizes": ["XS", "S", "M", "L", "XL", "XXL"] },
        { "name": "Pantalón 28–36", "sizes": ["28", "30", "32", "34", "36"] },
        { "name": "Unitalla", "sizes": ["Única"] }
      ],
      "sizeCurve": {}
    }'::jsonb),
    (p_business, 'sales', '{
      "channels": ["tienda", "web", "instagram", "whatsapp"],
      "carriers": ["Estafeta", "FedEx", "DHL", "Paquetexpress", "J&T"],
      "paymentFees": { "efectivo": 0, "transferencia": 0, "tarjeta": 0.036, "mercadopago": 0.0406, "paypal": 0.0458 }
    }'::jsonb),
    (p_business, 'wholesale', '{
      "enabled": false,
      "tiers": [ { "id": "lista", "name": "Precio de lista", "minPieces": 1, "discount": 0, "description": "Precio de lista" } ],
      "distributorCustomerMin": 0,
      "depositPct": 0,
      "freeShippingFrom": 0,
      "flatShipping": 0,
      "validityDays": 7,
      "packages": [],
      "bank": { "bank": "", "holder": "", "clabe": "" }
    }'::jsonb)
  on conflict (business_id, key) do nothing;
end;
$$;

-- Con `business_name` crea un negocio nuevo y el usuario es su dueño; con `invite_code` entra a un
-- negocio existente como pendiente de aprobación.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_name text := coalesce(nullif(trim(new.raw_user_meta_data ->> 'name'), ''), split_part(coalesce(new.email, ''), '@', 1));
  v_business_name text := nullif(trim(new.raw_user_meta_data ->> 'business_name'), '');
  v_code text := nullif(upper(trim(new.raw_user_meta_data ->> 'invite_code')), '');
  v_business uuid;
  v_branch text;
begin
  if v_business_name is not null then
    insert into public.businesses (name) values (v_business_name) returning id into v_business;
    perform public.seed_business_defaults(v_business);
    select id into v_branch from public.branches where business_id = v_business and is_warehouse;
    insert into public.profiles (id, business_id, name, email, role, branch)
    values (new.id, v_business, v_name, new.email, 'dueno', v_branch);
  elsif v_code is not null then
    select id into v_business from public.businesses where invite_code = v_code;
    if v_business is null then raise exception 'Código de invitación inválido'; end if;
    insert into public.profiles (id, business_id, name, email, role)
    values (new.id, v_business, v_name, new.email, 'pendiente');
  else
    raise exception 'Falta el nombre del negocio o el código de invitación';
  end if;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

commit;


-- -----------------------------------------------------------------------------
-- 20261019000200_seguridad.sql
-- -----------------------------------------------------------------------------
begin;

-- Boutique ERP · 2/4 · Seguridad por filas (RLS)
-- · Toda política exige que la fila sea del negocio del usuario (business_id = current_business_id()).
-- · Dueño: todo su negocio.  · Vendedor: opera (ventas, clientes, cotizaciones, ajustes) pero no ve
--   gastos ni cambia precios.  · Pendiente: sin acceso hasta que el dueño lo apruebe.
-- stock, movements y orders no tienen políticas de escritura: solo cambian con las funciones
-- atómicas de la migración 3. businesses tampoco: se edita con update_business().

alter table public.businesses enable row level security;
alter table public.branches enable row level security;
alter table public.profiles enable row level security;
alter table public.products enable row level security;
alter table public.stock enable row level security;
alter table public.movements enable row level security;
alter table public.customers enable row level security;
alter table public.orders enable row level security;
alter table public.quotes enable row level security;
alter table public.expenses enable row level security;
alter table public.settings enable row level security;

-- Negocio: el equipo aprobado lee el suyo
create policy "equipo lee su negocio" on public.businesses
  for select to authenticated using (id = (select public.current_business_id()) and public.is_member());

-- Perfiles: cada quien ve el suyo; el dueño ve a todo el equipo de su negocio.
create policy "perfil propio o dueño" on public.profiles
  for select to authenticated
  using (business_id = (select public.current_business_id()) and (id = auth.uid() or public.is_owner()));

-- Sucursales: el equipo las lee; el dueño las crea y edita (no se borran, se archivan)
create policy "equipo lee sucursales" on public.branches
  for select to authenticated using (business_id = (select public.current_business_id()) and public.is_member());
create policy "dueño da de alta sucursales" on public.branches
  for insert to authenticated with check (business_id = (select public.current_business_id()) and public.is_owner());
create policy "dueño edita sucursales" on public.branches
  for update to authenticated
  using (business_id = (select public.current_business_id()) and public.is_owner())
  with check (business_id = (select public.current_business_id()) and public.is_owner());

-- Lectura para el equipo aprobado
create policy "equipo lee productos" on public.products
  for select to authenticated using (business_id = (select public.current_business_id()) and public.is_member());
create policy "equipo lee stock" on public.stock
  for select to authenticated using (business_id = (select public.current_business_id()) and public.is_member());
create policy "equipo lee movimientos" on public.movements
  for select to authenticated using (business_id = (select public.current_business_id()) and public.is_member());
create policy "equipo lee clientes" on public.customers
  for select to authenticated using (business_id = (select public.current_business_id()) and public.is_member());
create policy "equipo lee pedidos" on public.orders
  for select to authenticated using (business_id = (select public.current_business_id()) and public.is_member());
create policy "equipo lee cotizaciones" on public.quotes
  for select to authenticated using (business_id = (select public.current_business_id()) and public.is_member());
create policy "equipo lee configuración" on public.settings
  for select to authenticated using (business_id = (select public.current_business_id()) and public.is_member());

-- Catálogo, precios y configuración: solo el dueño
create policy "dueño da de alta productos" on public.products
  for insert to authenticated with check (business_id = (select public.current_business_id()) and public.is_owner());
create policy "dueño edita productos" on public.products
  for update to authenticated
  using (business_id = (select public.current_business_id()) and public.is_owner())
  with check (business_id = (select public.current_business_id()) and public.is_owner());
create policy "dueño gestiona configuración" on public.settings
  for all to authenticated
  using (business_id = (select public.current_business_id()) and public.is_owner())
  with check (business_id = (select public.current_business_id()) and public.is_owner());

-- Clientes: todo el equipo los registra y edita
create policy "equipo registra clientes" on public.customers
  for insert to authenticated with check (business_id = (select public.current_business_id()) and public.is_member());
create policy "equipo edita clientes" on public.customers
  for update to authenticated
  using (business_id = (select public.current_business_id()) and public.is_member())
  with check (business_id = (select public.current_business_id()) and public.is_member());

-- Cotizaciones: el equipo cambia su estado (el alta y edición van por save_quote)
create policy "equipo actualiza cotizaciones" on public.quotes
  for update to authenticated
  using (business_id = (select public.current_business_id()) and public.is_member())
  with check (business_id = (select public.current_business_id()) and public.is_member());

-- Gastos: exclusivos del dueño
create policy "dueño gestiona gastos" on public.expenses
  for all to authenticated
  using (business_id = (select public.current_business_id()) and public.is_owner())
  with check (business_id = (select public.current_business_id()) and public.is_owner());

-- ---------------------------------------------------------------------------
-- Administración del negocio y del equipo
-- ---------------------------------------------------------------------------

-- La pantalla de registro con código de invitación muestra el nombre del negocio, sin exponer más.
create or replace function public.invite_lookup(p_code text) returns text
language sql stable security definer set search_path = public as $$
  select name from public.businesses where invite_code = upper(trim(p_code))
$$;

-- El dueño renueva el código; el anterior deja de funcionar.
create or replace function public.regenerate_invite_code() returns text
language plpgsql security definer set search_path = public as $$
declare v_code text;
begin
  if not public.is_owner() then raise exception 'Solo el dueño puede cambiar el código de invitación'; end if;
  update public.businesses set invite_code = public.generate_invite_code()
   where id = public.current_business_id()
  returning invite_code into v_code;
  return v_code;
end;
$$;

-- Nombre y prefijos de folio del negocio (los contadores no se editan desde la app).
create or replace function public.update_business(p_name text, p_order_prefix text, p_quote_prefix text)
returns public.businesses
language plpgsql security definer set search_path = public as $$
declare
  v public.businesses;
  v_name text := trim(coalesce(p_name, ''));
  v_order text := trim(coalesce(p_order_prefix, ''));
  v_quote text := trim(coalesce(p_quote_prefix, ''));
begin
  if not public.is_owner() then raise exception 'Solo el dueño puede editar el negocio'; end if;
  if v_name = '' then raise exception 'El nombre del negocio es obligatorio'; end if;
  if v_order = '' or v_quote = '' then raise exception 'Los prefijos de folio no pueden estar vacíos'; end if;
  if length(v_order) > 10 or length(v_quote) > 10 then raise exception 'Los prefijos de folio admiten hasta 10 caracteres'; end if;
  update public.businesses set name = v_name, order_prefix = v_order, quote_prefix = v_quote
   where id = public.current_business_id()
  returning * into v;
  return v;
end;
$$;

-- El dueño aprueba colaboradores, cambia su rol o su sucursal (siempre dentro de su negocio).
create or replace function public.set_member(p_id uuid, p_role public.app_role, p_branch text)
returns public.profiles
language plpgsql security definer set search_path = public as $$
declare v public.profiles; v_business uuid := public.current_business_id();
begin
  if not public.is_owner() then raise exception 'Solo el dueño puede administrar el equipo'; end if;
  if p_id = auth.uid() then raise exception 'No puedes cambiar tu propio rol'; end if;
  if p_role = 'dueno' then raise exception 'Solo puede haber un dueño'; end if;
  if p_branch is not null and not exists (select 1 from public.branches where id = p_branch and business_id = v_business) then
    raise exception 'Sucursal inválida';
  end if;
  update public.profiles set role = p_role, branch = p_branch where id = p_id and business_id = v_business returning * into v;
  if v.id is null then raise exception 'Colaborador no encontrado'; end if;
  return v;
end;
$$;

commit;


-- -----------------------------------------------------------------------------
-- 20261019000300_operaciones.sql
-- -----------------------------------------------------------------------------
begin;

-- Boutique ERP · 3/4 · Operaciones atómicas
-- Cada función valida permisos, bloquea las filas de existencia que toca y deja rastro en
-- `movements`. Así dos sucursales no pueden vender la misma última pieza. Todas filtran por el
-- negocio del usuario en sesión y rechazan sucursales, clientes o filas de otro negocio.

create or replace function public.assert_member() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_member() then raise exception 'No autorizado'; end if;
end;
$$;

-- Crea un pedido: valida y descuenta existencias en la sucursal que surte.
-- p: { channel, customerId, customerName, branch, items[], discount, shipping, payments[], status?,
--      shippingInfo, notes, quoteId, tierId, seller }
create or replace function public.create_order(p jsonb) returns public.orders
language plpgsql security definer set search_path = public as $$
declare
  v public.orders;
  v_business uuid := public.current_business_id();
  it jsonb;
  cur int;
  br text := p ->> 'branch';
  v_customer text := nullif(p ->> 'customerId', '');
  v_subtotal numeric := 0;
  v_discount numeric := coalesce((p ->> 'discount')::numeric, 0);
  v_shipping numeric := coalesce((p ->> 'shipping')::numeric, 0);
  v_total numeric;
  v_payments jsonb;
  v_paid numeric;
  v_folio text;
  v_my_branch text;
begin
  perform public.assert_member();
  if jsonb_array_length(coalesce(p -> 'items', '[]'::jsonb)) = 0 then raise exception 'El pedido no tiene productos'; end if;
  if not exists (select 1 from public.branches where id = br and business_id = v_business) then raise exception 'Sucursal inválida'; end if;
  if v_customer is not null and not exists (select 1 from public.customers where id = v_customer and business_id = v_business) then
    raise exception 'Cliente inválido';
  end if;

  -- Los vendedores solo pueden vender en mostrador de su sucursal asignada
  if p ->> 'channel' = 'tienda' and not public.is_owner() then
    select branch into v_my_branch from public.profiles where id = auth.uid();
    if br is distinct from v_my_branch then
      raise exception 'Solo puedes vender en tu sucursal asignada';
    end if;
  end if;

  -- Orden fijo de bloqueo para evitar interbloqueos entre ventas simultáneas
  for it in select value from jsonb_array_elements(p -> 'items') order by value ->> 'variantKey' loop
    if (it ->> 'qty')::int <= 0 then raise exception 'Cantidad inválida'; end if;
    select qty into cur from public.stock
     where variant_key = it ->> 'variantKey' and branch = br and business_id = v_business for update;
    if coalesce(cur, 0) < (it ->> 'qty')::int then
      raise exception 'Sin existencia suficiente: % % talla % (hay %)', it ->> 'name', it ->> 'color', it ->> 'size', coalesce(cur, 0);
    end if;
    update public.stock set qty = qty - (it ->> 'qty')::int
     where variant_key = it ->> 'variantKey' and branch = br and business_id = v_business;
    v_subtotal := v_subtotal + (it ->> 'qty')::int * (it ->> 'unitPrice')::numeric;
  end loop;

  v_total := v_subtotal - v_discount + v_shipping;
  select coalesce(jsonb_agg(x || jsonb_build_object('id', gen_random_uuid()::text, 'date', now())), '[]'::jsonb)
    into v_payments
  from jsonb_array_elements(coalesce(p -> 'payments', '[]'::jsonb)) x
  where (x ->> 'amount')::numeric > 0;
  select coalesce(sum((x ->> 'amount')::numeric), 0) into v_paid from jsonb_array_elements(v_payments) x;

  -- Folio consecutivo del negocio
  update public.businesses set next_order_folio = next_order_folio + 1
   where id = v_business
  returning order_prefix || (next_order_folio - 1)::text into v_folio;

  insert into public.orders (business_id, folio, channel, customer_id, customer_name, branch, items, subtotal, discount, shipping, total,
                             payments, status, shipping_info, notes, quote_id, tier_id, seller)
  values (
    v_business, v_folio, p ->> 'channel', v_customer, p ->> 'customerName', br, p -> 'items',
    v_subtotal, v_discount, v_shipping, v_total, v_payments,
    coalesce(p ->> 'status', case when v_paid >= v_total then 'pagado' when v_paid > 0 then 'apartado' else 'pendiente' end),
    p -> 'shippingInfo', p ->> 'notes', p ->> 'quoteId', p ->> 'tierId', p ->> 'seller'
  )
  returning * into v;

  insert into public.movements (business_id, type, product_id, variant_key, branch, qty, ref)
  select v_business, 'venta', s.product_id, s.variant_key, br, -(x ->> 'qty')::int, v_folio
  from jsonb_array_elements(p -> 'items') x
  join public.stock s on s.variant_key = x ->> 'variantKey' and s.branch = br and s.business_id = v_business;

  return v;
end;
$$;

-- Registra un pago y actualiza el estado (pendiente → apartado → pagado).
create or replace function public.add_payment(p_order text, p_payment jsonb) returns public.orders
language plpgsql security definer set search_path = public as $$
declare v public.orders; v_paid numeric; v_business uuid := public.current_business_id();
begin
  perform public.assert_member();
  if coalesce((p_payment ->> 'amount')::numeric, 0) <= 0 then raise exception 'Monto inválido'; end if;
  update public.orders
     set payments = payments || jsonb_build_array(p_payment || jsonb_build_object('id', gen_random_uuid()::text, 'date', now()))
   where id = p_order and business_id = v_business and status <> 'cancelado'
  returning * into v;
  if v.id is null then raise exception 'Pedido no encontrado o cancelado'; end if;
  select coalesce(sum((x ->> 'amount')::numeric), 0) into v_paid from jsonb_array_elements(v.payments) x;
  if v_paid >= v.total and v.status in ('pendiente', 'apartado') then
    update public.orders set status = 'pagado' where id = p_order returning * into v;
  elsif v_paid > 0 and v.status = 'pendiente' then
    update public.orders set status = 'apartado' where id = p_order returning * into v;
  end if;
  return v;
end;
$$;

-- Cambia el estado del pedido; cancelar regresa las piezas a la sucursal que surtió.
create or replace function public.set_order_status(p_order text, p_status text, p_shipping jsonb default null)
returns public.orders
language plpgsql security definer set search_path = public as $$
declare v public.orders; prev text; v_business uuid := public.current_business_id();
begin
  perform public.assert_member();
  select status into prev from public.orders where id = p_order and business_id = v_business for update;
  if prev is null then raise exception 'Pedido no encontrado'; end if;
  if prev = 'cancelado' then raise exception 'El pedido ya está cancelado'; end if;

  update public.orders
     set status = p_status,
         shipping_info = case when p_shipping is null then shipping_info else coalesce(shipping_info, '{}'::jsonb) || p_shipping end
   where id = p_order and business_id = v_business
  returning * into v;

  if p_status = 'cancelado' then
    update public.stock s set qty = s.qty + (x ->> 'qty')::int
      from jsonb_array_elements(v.items) x
     where s.variant_key = x ->> 'variantKey' and s.branch = v.branch and s.business_id = v_business;
    insert into public.movements (business_id, type, product_id, variant_key, branch, qty, ref, note)
    select v_business, 'cancelacion', s.product_id, s.variant_key, v.branch, (x ->> 'qty')::int, v.folio, 'Regreso a inventario por cancelación'
    from jsonb_array_elements(v.items) x
    join public.stock s on s.variant_key = x ->> 'variantKey' and s.branch = v.branch and s.business_id = v_business;
  end if;
  return v;
end;
$$;

-- Entradas de mercancía (solo dueño) y ajustes (equipo). qty con signo.
create or replace function public.move_stock(p_entries jsonb, p_branch text, p_type text, p_ref text default null, p_note text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare e jsonb; cur int; v_product text; v_business uuid := public.current_business_id();
begin
  perform public.assert_member();
  if p_type not in ('entrada', 'ajuste') then raise exception 'Tipo de movimiento inválido'; end if;
  if p_type = 'entrada' and not public.is_owner() then raise exception 'Solo el dueño registra entradas de mercancía'; end if;
  if not exists (select 1 from public.branches where id = p_branch and business_id = v_business) then raise exception 'Sucursal inválida'; end if;
  for e in select value from jsonb_array_elements(p_entries) order by value ->> 'variantKey' loop
    continue when coalesce((e ->> 'qty')::int, 0) = 0;
    select product_id, qty into v_product, cur from public.stock
     where variant_key = e ->> 'variantKey' and branch = p_branch and business_id = v_business for update;
    if cur is null then raise exception 'Variante inexistente: %', e ->> 'variantKey'; end if;
    update public.stock set qty = greatest(0, qty + (e ->> 'qty')::int)
     where variant_key = e ->> 'variantKey' and branch = p_branch and business_id = v_business;
    insert into public.movements (business_id, type, product_id, variant_key, branch, qty, ref, note)
    values (v_business, p_type, v_product, e ->> 'variantKey', p_branch,
            greatest(-cur, (e ->> 'qty')::int), p_ref, p_note);
  end loop;
end;
$$;

-- Traspaso entre sucursales del negocio (la bodega es una sucursal más).
create or replace function public.transfer_stock(p_entries jsonb, p_from text, p_to text) returns void
language plpgsql security definer set search_path = public as $$
declare
  e jsonb; cur int; v_product text;
  v_business uuid := public.current_business_id();
  v_ref text := 'TR-' || to_char(now(), 'YYMMDDHH24MISS');
  v_from_name text;
  v_to_name text;
begin
  perform public.assert_member();
  if p_from = p_to then raise exception 'Elige ubicaciones distintas'; end if;
  select name into v_from_name from public.branches where id = p_from and business_id = v_business;
  select name into v_to_name from public.branches where id = p_to and business_id = v_business;
  if v_from_name is null or v_to_name is null then raise exception 'Sucursal inválida'; end if;
  for e in select value from jsonb_array_elements(p_entries) order by value ->> 'variantKey' loop
    continue when coalesce((e ->> 'qty')::int, 0) <= 0;
    -- Bloquea origen y destino en el mismo orden para que dos traspasos opuestos no se interbloqueen
    perform 1 from public.stock
     where variant_key = e ->> 'variantKey' and branch in (p_from, p_to) and business_id = v_business
     order by branch for update;
    select product_id, qty into v_product, cur from public.stock
     where variant_key = e ->> 'variantKey' and branch = p_from and business_id = v_business;
    if coalesce(cur, 0) < (e ->> 'qty')::int then raise exception 'Sin existencia suficiente para traspasar %', e ->> 'variantKey'; end if;
    update public.stock set qty = qty + (e ->> 'qty')::int
     where variant_key = e ->> 'variantKey' and branch = p_to and business_id = v_business;
    if not found then raise exception 'Variante inexistente en el destino: %', e ->> 'variantKey'; end if;
    update public.stock set qty = qty - (e ->> 'qty')::int
     where variant_key = e ->> 'variantKey' and branch = p_from and business_id = v_business;
    insert into public.movements (business_id, type, product_id, variant_key, branch, qty, ref, note) values
      (v_business, 'traspaso', v_product, e ->> 'variantKey', p_from, -(e ->> 'qty')::int, v_ref, 'Hacia ' || v_to_name),
      (v_business, 'traspaso', v_product, e ->> 'variantKey', p_to, (e ->> 'qty')::int, v_ref, 'Desde ' || v_from_name);
  end loop;
end;
$$;

-- Conteo físico: fija la existencia contada y registra la diferencia como ajuste.
create or replace function public.set_stock_count(p_branch text, p_entries jsonb, p_note text default 'Conteo físico')
returns int
language plpgsql security definer set search_path = public as $$
declare e jsonb; cur int; v_product text; changed int := 0; v_business uuid := public.current_business_id();
begin
  perform public.assert_member();
  if not exists (select 1 from public.branches where id = p_branch and business_id = v_business) then raise exception 'Sucursal inválida'; end if;
  for e in select value from jsonb_array_elements(p_entries) order by value ->> 'variantKey' loop
    if (e ->> 'qty')::int < 0 then raise exception 'La existencia no puede ser negativa'; end if;
    select product_id, qty into v_product, cur from public.stock
     where variant_key = e ->> 'variantKey' and branch = p_branch and business_id = v_business for update;
    if cur is null then raise exception 'Variante inexistente: %', e ->> 'variantKey'; end if;
    continue when cur = (e ->> 'qty')::int;
    update public.stock set qty = (e ->> 'qty')::int
     where variant_key = e ->> 'variantKey' and branch = p_branch and business_id = v_business;
    insert into public.movements (business_id, type, product_id, variant_key, branch, qty, note)
    values (v_business, 'ajuste', v_product, e ->> 'variantKey', p_branch, (e ->> 'qty')::int - cur, p_note);
    changed := changed + 1;
  end loop;
  return changed;
end;
$$;

-- Alta o edición de cotización con folio consecutivo del negocio.
create or replace function public.save_quote(p jsonb) returns public.quotes
language plpgsql security definer set search_path = public as $$
declare v public.quotes; v_business uuid := public.current_business_id(); v_folio text;
begin
  perform public.assert_member();
  if not exists (select 1 from public.customers where id = p ->> 'customerId' and business_id = v_business) then
    raise exception 'Cliente inválido';
  end if;
  if nullif(p ->> 'id', '') is not null then
    update public.quotes set
      valid_until = (p ->> 'validUntil')::timestamptz, customer_id = p ->> 'customerId', customer_name = p ->> 'customerName',
      items = p -> 'items', tier_id = p ->> 'tierId', subtotal_list = (p ->> 'subtotalList')::numeric,
      discount = (p ->> 'discount')::numeric, subtotal = (p ->> 'subtotal')::numeric, shipping = (p ->> 'shipping')::numeric,
      total = (p ->> 'total')::numeric, deposit_pct = (p ->> 'depositPct')::numeric, status = p ->> 'status', notes = p ->> 'notes'
    where id = p ->> 'id' and business_id = v_business and status <> 'convertida'
    returning * into v;
    if v.id is not null then return v; end if;
  end if;

  update public.businesses set next_quote_folio = next_quote_folio + 1
   where id = v_business
  returning quote_prefix || lpad((next_quote_folio - 1)::text, 4, '0') into v_folio;

  insert into public.quotes (business_id, folio, valid_until, customer_id, customer_name, items, tier_id, subtotal_list, discount, subtotal,
                             shipping, total, deposit_pct, status, notes)
  values (v_business, v_folio, (p ->> 'validUntil')::timestamptz, p ->> 'customerId',
          p ->> 'customerName', p -> 'items', p ->> 'tierId', (p ->> 'subtotalList')::numeric, (p ->> 'discount')::numeric,
          (p ->> 'subtotal')::numeric, (p ->> 'shipping')::numeric, (p ->> 'total')::numeric, (p ->> 'depositPct')::numeric,
          p ->> 'status', p ->> 'notes')
  returning * into v;
  return v;
end;
$$;

-- Convierte una cotización en pedido de mayoreo (aparta de la sucursal que surte mayoreo y registra el anticipo).
create or replace function public.convert_quote(p_quote text, p_deposit jsonb) returns public.orders
language plpgsql security definer set search_path = public as $$
declare
  q public.quotes; c public.customers; o public.orders;
  v_business uuid := public.current_business_id();
  v_warehouse text;
begin
  perform public.assert_member();
  select * into q from public.quotes where id = p_quote and business_id = v_business for update;
  if q.id is null then raise exception 'Cotización no encontrada'; end if;
  if q.status = 'convertida' then raise exception 'La cotización ya es un pedido'; end if;
  select id into v_warehouse from public.branches where business_id = v_business and is_warehouse;
  if v_warehouse is null then raise exception 'Configura qué sucursal surte el mayoreo'; end if;
  select * into c from public.customers where id = q.customer_id and business_id = v_business;
  o := public.create_order(jsonb_build_object(
    'channel', 'mayoreo', 'customerId', q.customer_id, 'customerName', q.customer_name, 'branch', v_warehouse,
    'items', q.items, 'shipping', q.shipping, 'tierId', q.tier_id, 'quoteId', q.id,
    'payments', case when coalesce((p_deposit ->> 'amount')::numeric, 0) > 0 then jsonb_build_array(p_deposit) else '[]'::jsonb end,
    'seller', (select name from public.profiles where id = auth.uid()),
    'shippingInfo', case when c.id is null then null else jsonb_build_object('city', c.city || ', ' || c.state) end
  ));
  update public.quotes set status = 'convertida', order_id = o.id where id = q.id and business_id = v_business;
  return o;
end;
$$;

-- ---------------------------------------------------------------------------
-- Permisos de ejecución y tiempo real
-- ---------------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated;
-- Internas: solo las llaman otras funciones (o el trigger de alta), nunca la app.
revoke execute on function public.seed_business_defaults(uuid) from authenticated;
revoke execute on function public.generate_invite_code() from authenticated;
grant execute on function public.invite_lookup(text) to anon;

-- La app se actualiza sola cuando otro usuario vende, mueve inventario o cambia la configuración.
do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['orders', 'stock', 'quotes', 'customers', 'products', 'expenses', 'branches', 'settings'] loop
      if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end;
$$;

commit;


-- -----------------------------------------------------------------------------
-- 20261019000400_storage.sql
-- -----------------------------------------------------------------------------
begin;

-- Boutique ERP · 4/4 · Almacenamiento de logotipos
-- Bucket público `logos`. Ruta: <business_id>/<archivo>. Solo el dueño de ese negocio puede subir,
-- reemplazar o borrar dentro de su carpeta; la URL pública se guarda en profile.logoUrl.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('logos', 'logos', true, 2097152, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update
  set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- Listar y reemplazar (upsert) necesitan lectura: cada quien ve solo la carpeta de su negocio
create policy "equipo lee logos de su negocio" on storage.objects
  for select to authenticated
  using (bucket_id = 'logos' and (storage.foldername(name))[1] = (select public.current_business_id())::text);

create policy "dueño sube logos" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'logos' and public.is_owner() and (storage.foldername(name))[1] = (select public.current_business_id())::text);

create policy "dueño reemplaza logos" on storage.objects
  for update to authenticated
  using (bucket_id = 'logos' and public.is_owner() and (storage.foldername(name))[1] = (select public.current_business_id())::text)
  with check (bucket_id = 'logos' and public.is_owner() and (storage.foldername(name))[1] = (select public.current_business_id())::text);

create policy "dueño borra logos" on storage.objects
  for delete to authenticated
  using (bucket_id = 'logos' and public.is_owner() and (storage.foldername(name))[1] = (select public.current_business_id())::text);

commit;


-- -----------------------------------------------------------------------------
-- 20261020000100_correcciones.sql
-- -----------------------------------------------------------------------------
begin;

-- Boutique ERP · Correcciones encontradas por las pruebas

-- create_order: rechaza precios, descuentos, envíos y pagos incoherentes.
create or replace function public.create_order(p jsonb) returns public.orders
language plpgsql security definer set search_path = public as $$
declare
  v public.orders;
  v_business uuid := public.current_business_id();
  it jsonb;
  cur int;
  br text := p ->> 'branch';
  v_customer text := nullif(p ->> 'customerId', '');
  v_subtotal numeric := 0;
  v_discount numeric := coalesce((p ->> 'discount')::numeric, 0);
  v_shipping numeric := coalesce((p ->> 'shipping')::numeric, 0);
  v_total numeric;
  v_payments jsonb;
  v_paid numeric;
  v_folio text;
  v_my_branch text;
begin
  perform public.assert_member();
  if jsonb_array_length(coalesce(p -> 'items', '[]'::jsonb)) = 0 then raise exception 'El pedido no tiene productos'; end if;
  if not exists (select 1 from public.branches where id = br and business_id = v_business) then raise exception 'Sucursal inválida'; end if;
  if v_customer is not null and not exists (select 1 from public.customers where id = v_customer and business_id = v_business) then
    raise exception 'Cliente inválido';
  end if;

  -- Los vendedores solo pueden vender en mostrador de su sucursal asignada
  if p ->> 'channel' = 'tienda' and not public.is_owner() then
    select branch into v_my_branch from public.profiles where id = auth.uid();
    if br is distinct from v_my_branch then
      raise exception 'Solo puedes vender en tu sucursal asignada';
    end if;
  end if;

  -- Orden fijo de bloqueo para evitar interbloqueos entre ventas simultáneas
  for it in select value from jsonb_array_elements(p -> 'items') order by value ->> 'variantKey' loop
    if (it ->> 'qty')::int <= 0 then raise exception 'Cantidad inválida'; end if;
    if coalesce((it ->> 'unitPrice')::numeric, -1) < 0 then raise exception 'Precio inválido'; end if;
    select qty into cur from public.stock
     where variant_key = it ->> 'variantKey' and branch = br and business_id = v_business for update;
    if coalesce(cur, 0) < (it ->> 'qty')::int then
      raise exception 'Sin existencia suficiente: % % talla % (hay %)', it ->> 'name', it ->> 'color', it ->> 'size', coalesce(cur, 0);
    end if;
    update public.stock set qty = qty - (it ->> 'qty')::int
     where variant_key = it ->> 'variantKey' and branch = br and business_id = v_business;
    v_subtotal := v_subtotal + (it ->> 'qty')::int * (it ->> 'unitPrice')::numeric;
  end loop;

  if v_discount < 0 or v_discount > v_subtotal then raise exception 'Descuento inválido'; end if;
  if v_shipping < 0 then raise exception 'Envío inválido'; end if;
  v_total := v_subtotal - v_discount + v_shipping;
  select coalesce(jsonb_agg(x || jsonb_build_object('id', gen_random_uuid()::text, 'date', now())), '[]'::jsonb)
    into v_payments
  from jsonb_array_elements(coalesce(p -> 'payments', '[]'::jsonb)) x
  where (x ->> 'amount')::numeric > 0;
  select coalesce(sum((x ->> 'amount')::numeric), 0) into v_paid from jsonb_array_elements(v_payments) x;
  if v_paid > v_total then raise exception 'Los pagos exceden el total del pedido'; end if;

  -- Folio consecutivo del negocio
  update public.businesses set next_order_folio = next_order_folio + 1
   where id = v_business
  returning order_prefix || (next_order_folio - 1)::text into v_folio;

  insert into public.orders (business_id, folio, channel, customer_id, customer_name, branch, items, subtotal, discount, shipping, total,
                             payments, status, shipping_info, notes, quote_id, tier_id, seller)
  values (
    v_business, v_folio, p ->> 'channel', v_customer, p ->> 'customerName', br, p -> 'items',
    v_subtotal, v_discount, v_shipping, v_total, v_payments,
    coalesce(p ->> 'status', case when v_paid >= v_total then 'pagado' when v_paid > 0 then 'apartado' else 'pendiente' end),
    p -> 'shippingInfo', p ->> 'notes', p ->> 'quoteId', p ->> 'tierId', p ->> 'seller'
  )
  returning * into v;

  insert into public.movements (business_id, type, product_id, variant_key, branch, qty, ref)
  select v_business, 'venta', s.product_id, s.variant_key, br, -(x ->> 'qty')::int, v_folio
  from jsonb_array_elements(p -> 'items') x
  join public.stock s on s.variant_key = x ->> 'variantKey' and s.branch = br and s.business_id = v_business;

  return v;
end;
$$;

-- add_payment: bloquea el pedido y no admite más que el saldo pendiente.
create or replace function public.add_payment(p_order text, p_payment jsonb) returns public.orders
language plpgsql security definer set search_path = public as $$
declare v public.orders; v_paid numeric; v_due numeric; v_business uuid := public.current_business_id();
begin
  perform public.assert_member();
  if coalesce((p_payment ->> 'amount')::numeric, 0) <= 0 then raise exception 'Monto inválido'; end if;
  select total - coalesce((select sum((x ->> 'amount')::numeric) from jsonb_array_elements(payments) x), 0)
    into v_due from public.orders where id = p_order and business_id = v_business and status <> 'cancelado' for update;
  if v_due is null then raise exception 'Pedido no encontrado o cancelado'; end if;
  if (p_payment ->> 'amount')::numeric > v_due then raise exception 'El pago excede el saldo pendiente'; end if;
  update public.orders
     set payments = payments || jsonb_build_array(p_payment || jsonb_build_object('id', gen_random_uuid()::text, 'date', now()))
   where id = p_order and business_id = v_business and status <> 'cancelado'
  returning * into v;
  if v.id is null then raise exception 'Pedido no encontrado o cancelado'; end if;
  select coalesce(sum((x ->> 'amount')::numeric), 0) into v_paid from jsonb_array_elements(v.payments) x;
  if v_paid >= v.total and v.status in ('pendiente', 'apartado') then
    update public.orders set status = 'pagado' where id = p_order returning * into v;
  elsif v_paid > 0 and v.status = 'pendiente' then
    update public.orders set status = 'apartado' where id = p_order returning * into v;
  end if;
  return v;
end;
$$;

-- save_quote: una cotización convertida ya es un pedido y no se edita ni se duplica.
create or replace function public.save_quote(p jsonb) returns public.quotes
language plpgsql security definer set search_path = public as $$
declare v public.quotes; v_business uuid := public.current_business_id(); v_folio text;
begin
  perform public.assert_member();
  if not exists (select 1 from public.customers where id = p ->> 'customerId' and business_id = v_business) then
    raise exception 'Cliente inválido';
  end if;
  if nullif(p ->> 'id', '') is not null then
    update public.quotes set
      valid_until = (p ->> 'validUntil')::timestamptz, customer_id = p ->> 'customerId', customer_name = p ->> 'customerName',
      items = p -> 'items', tier_id = p ->> 'tierId', subtotal_list = (p ->> 'subtotalList')::numeric,
      discount = (p ->> 'discount')::numeric, subtotal = (p ->> 'subtotal')::numeric, shipping = (p ->> 'shipping')::numeric,
      total = (p ->> 'total')::numeric, deposit_pct = (p ->> 'depositPct')::numeric, status = p ->> 'status', notes = p ->> 'notes'
    where id = p ->> 'id' and business_id = v_business and status <> 'convertida'
    returning * into v;
    if v.id is not null then return v; end if;
    if exists (select 1 from public.quotes where id = p ->> 'id' and business_id = v_business and status = 'convertida') then
      raise exception 'La cotización ya es un pedido';
    end if;
  end if;

  update public.businesses set next_quote_folio = next_quote_folio + 1
   where id = v_business
  returning quote_prefix || lpad((next_quote_folio - 1)::text, 4, '0') into v_folio;

  insert into public.quotes (business_id, folio, valid_until, customer_id, customer_name, items, tier_id, subtotal_list, discount, subtotal,
                             shipping, total, deposit_pct, status, notes)
  values (v_business, v_folio, (p ->> 'validUntil')::timestamptz, p ->> 'customerId',
          p ->> 'customerName', p -> 'items', p ->> 'tierId', (p ->> 'subtotalList')::numeric, (p ->> 'discount')::numeric,
          (p ->> 'subtotal')::numeric, (p ->> 'shipping')::numeric, (p ->> 'total')::numeric, (p ->> 'depositPct')::numeric,
          p ->> 'status', p ->> 'notes')
  returning * into v;
  return v;
end;
$$;

-- El "|" separa producto|color|talla en la llave de stock: no puede aparecer en colores ni tallas.
alter table public.products add constraint products_variante_sin_separador
  check (position('|' in array_to_string(sizes, ',') || colors::text) = 0);

commit;


-- -----------------------------------------------------------------------------
-- 20261020000200_decisiones.sql
-- -----------------------------------------------------------------------------
begin;

-- Boutique ERP · Decisiones de producto: costo oculto a vendedores, recoger en sucursal, transiciones de estado y límite de invitaciones

-- ---------------------------------------------------------------------------
-- Tablas nuevas y RLS
-- ---------------------------------------------------------------------------

-- El costo solo lo ve el dueño: vive aparte de products y orders, que leen los vendedores.
-- La llave compuesta impide que un negocio ocupe la fila de costo de un producto o pedido ajeno.
alter table public.products add constraint products_id_business_key unique (id, business_id);
alter table public.orders add constraint orders_id_business_key unique (id, business_id);

create table public.product_costs (
  product_id text primary key,
  business_id uuid not null default public.current_business_id() references public.businesses (id) on delete cascade,
  cost numeric(12, 2) not null default 0 check (cost >= 0),
  foreign key (product_id, business_id) references public.products (id, business_id) on delete cascade
);
create index product_costs_business_idx on public.product_costs (business_id);

-- costs = { "<variantKey>": <costo unitario al momento de la venta> }
create table public.order_costs (
  order_id text primary key,
  business_id uuid not null default public.current_business_id() references public.businesses (id) on delete cascade,
  costs jsonb not null default '{}',
  foreign key (order_id, business_id) references public.orders (id, business_id) on delete cascade
);
create index order_costs_business_idx on public.order_costs (business_id);

alter table public.product_costs enable row level security;
alter table public.order_costs enable row level security;

create policy "dueño gestiona costos de productos" on public.product_costs
  for all to authenticated
  using (business_id = (select public.current_business_id()) and public.is_owner())
  with check (business_id = (select public.current_business_id()) and public.is_owner());

create policy "dueño gestiona costos de pedidos" on public.order_costs
  for all to authenticated
  using (business_id = (select public.current_business_id()) and public.is_owner())
  with check (business_id = (select public.current_business_id()) and public.is_owner());

-- Recoge en sucursal deja de ser texto en las notas.
alter table public.orders add column pickup boolean not null default false;

-- Intentos de consulta de códigos de invitación; sin políticas ni permisos, solo la función los toca.
create table public.invite_attempts (
  key text not null,
  at timestamptz not null default now()
);
create index invite_attempts_key_at_idx on public.invite_attempts (key, at);
alter table public.invite_attempts enable row level security;
revoke all on public.invite_attempts from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Copia de datos
-- ---------------------------------------------------------------------------
insert into public.product_costs (product_id, business_id, cost)
select id, business_id, cost from public.products;

insert into public.order_costs (order_id, business_id, costs)
select o.id, o.business_id,
       coalesce((select jsonb_object_agg(x ->> 'variantKey', x -> 'unitCost')
                   from jsonb_array_elements(o.items) x
                  where x ? 'variantKey' and x ? 'unitCost'), '{}'::jsonb)
  from public.orders o;

update public.orders set pickup = true where position('Recoge en sucursal' in coalesce(notes, '')) > 0;

-- ---------------------------------------------------------------------------
-- Quitar el costo de products, orders.items y quotes.items
-- ---------------------------------------------------------------------------
alter table public.products drop column cost;

update public.orders
   set items = (select coalesce(jsonb_agg(x - 'unitCost' order by n), '[]'::jsonb) from jsonb_array_elements(items) with ordinality t(x, n));
update public.quotes
   set items = (select coalesce(jsonb_agg(x - 'unitCost' order by n), '[]'::jsonb) from jsonb_array_elements(items) with ordinality t(x, n));

-- ---------------------------------------------------------------------------
-- Funciones
-- ---------------------------------------------------------------------------

-- create_order: ignora el unitCost del cliente; el costo sale de product_costs y se guarda en order_costs.
-- p: { channel, customerId, customerName, branch, items[], discount, shipping, payments[], status?,
--      shippingInfo, notes, pickup, quoteId, tierId, seller }
create or replace function public.create_order(p jsonb) returns public.orders
language plpgsql security definer set search_path = public as $$
declare
  v public.orders;
  v_business uuid := public.current_business_id();
  it jsonb;
  cur int;
  br text := p ->> 'branch';
  v_customer text := nullif(p ->> 'customerId', '');
  v_subtotal numeric := 0;
  v_discount numeric := coalesce((p ->> 'discount')::numeric, 0);
  v_shipping numeric := coalesce((p ->> 'shipping')::numeric, 0);
  v_total numeric;
  v_payments jsonb;
  v_paid numeric;
  v_folio text;
  v_my_branch text;
  v_items jsonb;
  v_costs jsonb := '{}'::jsonb;
begin
  perform public.assert_member();
  if jsonb_array_length(coalesce(p -> 'items', '[]'::jsonb)) = 0 then raise exception 'El pedido no tiene productos'; end if;
  if not exists (select 1 from public.branches where id = br and business_id = v_business) then raise exception 'Sucursal inválida'; end if;
  if v_customer is not null and not exists (select 1 from public.customers where id = v_customer and business_id = v_business) then
    raise exception 'Cliente inválido';
  end if;

  -- Los vendedores solo pueden vender en mostrador de su sucursal asignada
  if p ->> 'channel' = 'tienda' and not public.is_owner() then
    select branch into v_my_branch from public.profiles where id = auth.uid();
    if br is distinct from v_my_branch then
      raise exception 'Solo puedes vender en tu sucursal asignada';
    end if;
  end if;

  select coalesce(jsonb_agg(x - 'unitCost' order by n), '[]'::jsonb) into v_items
    from jsonb_array_elements(p -> 'items') with ordinality t(x, n);

  -- Orden fijo de bloqueo para evitar interbloqueos entre ventas simultáneas
  for it in select value from jsonb_array_elements(p -> 'items') order by value ->> 'variantKey' loop
    if (it ->> 'qty')::int <= 0 then raise exception 'Cantidad inválida'; end if;
    if coalesce((it ->> 'unitPrice')::numeric, -1) < 0 then raise exception 'Precio inválido'; end if;
    select qty into cur from public.stock
     where variant_key = it ->> 'variantKey' and branch = br and business_id = v_business for update;
    if coalesce(cur, 0) < (it ->> 'qty')::int then
      raise exception 'Sin existencia suficiente: % % talla % (hay %)', it ->> 'name', it ->> 'color', it ->> 'size', coalesce(cur, 0);
    end if;
    update public.stock set qty = qty - (it ->> 'qty')::int
     where variant_key = it ->> 'variantKey' and branch = br and business_id = v_business;
    v_subtotal := v_subtotal + (it ->> 'qty')::int * (it ->> 'unitPrice')::numeric;
    v_costs := v_costs || jsonb_build_object(it ->> 'variantKey', coalesce(
      (select pc.cost from public.stock s join public.product_costs pc on pc.product_id = s.product_id
        where s.variant_key = it ->> 'variantKey' and s.branch = br and s.business_id = v_business), 0));
  end loop;

  if v_discount < 0 or v_discount > v_subtotal then raise exception 'Descuento inválido'; end if;
  if v_shipping < 0 then raise exception 'Envío inválido'; end if;
  v_total := v_subtotal - v_discount + v_shipping;
  select coalesce(jsonb_agg(x || jsonb_build_object('id', gen_random_uuid()::text, 'date', now())), '[]'::jsonb)
    into v_payments
  from jsonb_array_elements(coalesce(p -> 'payments', '[]'::jsonb)) x
  where (x ->> 'amount')::numeric > 0;
  select coalesce(sum((x ->> 'amount')::numeric), 0) into v_paid from jsonb_array_elements(v_payments) x;
  if v_paid > v_total then raise exception 'Los pagos exceden el total del pedido'; end if;

  -- Folio consecutivo del negocio
  update public.businesses set next_order_folio = next_order_folio + 1
   where id = v_business
  returning order_prefix || (next_order_folio - 1)::text into v_folio;

  insert into public.orders (business_id, folio, channel, customer_id, customer_name, branch, items, subtotal, discount, shipping, total,
                             payments, status, shipping_info, notes, pickup, quote_id, tier_id, seller)
  values (
    v_business, v_folio, p ->> 'channel', v_customer, p ->> 'customerName', br, v_items,
    v_subtotal, v_discount, v_shipping, v_total, v_payments,
    coalesce(p ->> 'status', case when v_paid >= v_total then 'pagado' when v_paid > 0 then 'apartado' else 'pendiente' end),
    p -> 'shippingInfo', p ->> 'notes', coalesce((p ->> 'pickup')::boolean, false), p ->> 'quoteId', p ->> 'tierId', p ->> 'seller'
  )
  returning * into v;

  insert into public.order_costs (order_id, business_id, costs) values (v.id, v_business, v_costs);

  insert into public.movements (business_id, type, product_id, variant_key, branch, qty, ref)
  select v_business, 'venta', s.product_id, s.variant_key, br, -(x ->> 'qty')::int, v_folio
  from jsonb_array_elements(p -> 'items') x
  join public.stock s on s.variant_key = x ->> 'variantKey' and s.branch = br and s.business_id = v_business;

  return v;
end;
$$;

-- save_quote: guarda los items sin unitCost.
create or replace function public.save_quote(p jsonb) returns public.quotes
language plpgsql security definer set search_path = public as $$
declare v public.quotes; v_business uuid := public.current_business_id(); v_folio text; v_items jsonb;
begin
  perform public.assert_member();
  if not exists (select 1 from public.customers where id = p ->> 'customerId' and business_id = v_business) then
    raise exception 'Cliente inválido';
  end if;
  select coalesce(jsonb_agg(x - 'unitCost' order by n), '[]'::jsonb) into v_items
    from jsonb_array_elements(coalesce(p -> 'items', '[]'::jsonb)) with ordinality t(x, n);
  if nullif(p ->> 'id', '') is not null then
    update public.quotes set
      valid_until = (p ->> 'validUntil')::timestamptz, customer_id = p ->> 'customerId', customer_name = p ->> 'customerName',
      items = v_items, tier_id = p ->> 'tierId', subtotal_list = (p ->> 'subtotalList')::numeric,
      discount = (p ->> 'discount')::numeric, subtotal = (p ->> 'subtotal')::numeric, shipping = (p ->> 'shipping')::numeric,
      total = (p ->> 'total')::numeric, deposit_pct = (p ->> 'depositPct')::numeric, status = p ->> 'status', notes = p ->> 'notes'
    where id = p ->> 'id' and business_id = v_business and status <> 'convertida'
    returning * into v;
    if v.id is not null then return v; end if;
    if exists (select 1 from public.quotes where id = p ->> 'id' and business_id = v_business and status = 'convertida') then
      raise exception 'La cotización ya es un pedido';
    end if;
  end if;

  update public.businesses set next_quote_folio = next_quote_folio + 1
   where id = v_business
  returning quote_prefix || lpad((next_quote_folio - 1)::text, 4, '0') into v_folio;

  insert into public.quotes (business_id, folio, valid_until, customer_id, customer_name, items, tier_id, subtotal_list, discount, subtotal,
                             shipping, total, deposit_pct, status, notes)
  values (v_business, v_folio, (p ->> 'validUntil')::timestamptz, p ->> 'customerId',
          p ->> 'customerName', v_items, p ->> 'tierId', (p ->> 'subtotalList')::numeric, (p ->> 'discount')::numeric,
          (p ->> 'subtotal')::numeric, (p ->> 'shipping')::numeric, (p ->> 'total')::numeric, (p ->> 'depositPct')::numeric,
          p ->> 'status', p ->> 'notes')
  returning * into v;
  return v;
end;
$$;

-- set_order_status: cancelar regresa las piezas; enviado/entregado siguen el flujo pagado → enviado → entregado
-- (en "recoge en sucursal", pagado → entregado). pendiente/apartado/pagado los mueven los pagos, no esta función.
create or replace function public.set_order_status(p_order text, p_status text, p_shipping jsonb default null)
returns public.orders
language plpgsql security definer set search_path = public as $$
declare v public.orders; prev text; v_pickup boolean; v_business uuid := public.current_business_id();
begin
  perform public.assert_member();
  select status, pickup into prev, v_pickup from public.orders where id = p_order and business_id = v_business for update;
  if prev is null then raise exception 'Pedido no encontrado'; end if;
  if prev = 'cancelado' then raise exception 'El pedido ya está cancelado'; end if;
  if not (case p_status
            when 'cancelado' then prev <> 'entregado'
            when 'enviado' then prev = 'pagado' and not v_pickup
            when 'entregado' then prev = 'enviado' or (prev = 'pagado' and v_pickup)
            else false
          end) then
    raise exception 'No se puede cambiar el pedido de % a %', prev, p_status;
  end if;

  update public.orders
     set status = p_status,
         shipping_info = case when p_shipping is null then shipping_info else coalesce(shipping_info, '{}'::jsonb) || p_shipping end
   where id = p_order and business_id = v_business
  returning * into v;

  if p_status = 'cancelado' then
    update public.stock s set qty = s.qty + (x ->> 'qty')::int
      from jsonb_array_elements(v.items) x
     where s.variant_key = x ->> 'variantKey' and s.branch = v.branch and s.business_id = v_business;
    insert into public.movements (business_id, type, product_id, variant_key, branch, qty, ref, note)
    select v_business, 'cancelacion', s.product_id, s.variant_key, v.branch, (x ->> 'qty')::int, v.folio, 'Regreso a inventario por cancelación'
    from jsonb_array_elements(v.items) x
    join public.stock s on s.variant_key = x ->> 'variantKey' and s.branch = v.branch and s.business_id = v_business;
  end if;
  return v;
end;
$$;

-- invite_lookup: máximo 30 intentos por llave en 10 minutos.
-- shortcut: la llave sale de x-forwarded-for, que el cliente puede alterar; si hay abuso, mover el límite a una Edge Function.
create or replace function public.invite_lookup(p_code text) returns text
language plpgsql volatile security definer set search_path = public as $$
declare v_key text := coalesce(nullif(current_setting('request.headers', true), '')::json ->> 'x-forwarded-for', 'sin-ip');
begin
  delete from public.invite_attempts where at < now() - interval '1 hour';
  if (select count(*) from public.invite_attempts where key = v_key and at > now() - interval '10 minutes') >= 30 then
    raise exception 'Demasiados intentos, espera unos minutos';
  end if;
  insert into public.invite_attempts (key) values (v_key);
  return (select name from public.businesses where invite_code = upper(trim(p_code)));
end;
$$;
grant execute on function public.invite_lookup(text) to anon;

-- ---------------------------------------------------------------------------
-- Tiempo real
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['product_costs', 'order_costs'] loop
      if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end;
$$;

commit;


-- -----------------------------------------------------------------------------
-- 20261020000300_invite_lookup_edge.sql
-- -----------------------------------------------------------------------------
begin;

-- Boutique ERP · El límite de invite_lookup pasa a la Edge Function invite-lookup
-- La llave ya no sale de x-forwarded-for (el cliente la altera): la función manda la IP que pone
-- Cloudflare, y solo ella (service_role) puede consultar códigos.

drop function public.invite_lookup(text);

-- La limpieza de intentos viejos filtra solo por fecha; el índice (key, at) no le sirve.
create index invite_attempts_at_idx on public.invite_attempts (at);

create function public.invite_lookup(p_code text, p_key text) returns text
language plpgsql volatile security definer set search_path = public as $$
begin
  -- Serializa por llave: sin esto, una ráfaga en paralelo cuenta antes de que se guarden sus intentos.
  perform pg_advisory_xact_lock(hashtext('invite_lookup:' || p_key));
  delete from public.invite_attempts where at < now() - interval '1 hour';
  if (select count(*) from public.invite_attempts where key = p_key and at > now() - interval '10 minutes') >= 30 then
    -- PT429: PostgREST responde 429 y la función lo reconoce por el código.
    raise exception 'Demasiados intentos, espera unos minutos' using errcode = 'PT429';
  end if;
  insert into public.invite_attempts (key) values (p_key);
  return (select name from public.businesses where invite_code = upper(trim(p_code)));
end;
$$;
revoke execute on function public.invite_lookup(text, text) from public, anon, authenticated;
grant execute on function public.invite_lookup(text, text) to service_role;

commit;


-- -----------------------------------------------------------------------------
-- 20261021000100_membresias.sql
-- -----------------------------------------------------------------------------
begin;

-- Boutique ERP · Membresías Lite / Plus / Pro
-- · El estado se calcula con now() (sin tareas programadas): prueba de Pro de 14 días al alta; al vencer la
--   prueba o un plan pagado el negocio baja a Lite (tras 3 días de gracia si había pago). Nada se borra.
-- · Suspender es solo manual y bloquea todo vía is_member()/is_owner(), de las que cuelgan RLS y las RPC.
-- · Cobro manual: el administrador de la plataforma marca los pagos con las RPC admin_*.

create type public.plan_tier as enum ('lite', 'plus', 'pro');

-- Catálogo: cambiar precios o módulos son solo datos.
create table public.plans (
  id public.plan_tier primary key,
  name text not null,
  price_monthly numeric(12, 2) not null default 0,
  modules text[] not null,
  sort int not null
);
insert into public.plans (id, name, price_monthly, modules, sort) values
  ('lite', 'Lite', 0, '{panel,pos,pedidos,inventario,clientes}', 1),
  ('plus', 'Plus', 0, '{panel,pos,pedidos,inventario,clientes,mayoreo,finanzas}', 2),
  ('pro',  'Pro',  0, '{panel,pos,pedidos,inventario,clientes,mayoreo,finanzas,reportes}', 3);
alter table public.plans enable row level security;
create policy "todos leen planes" on public.plans for select to authenticated using (true);

-- Los negocios existentes quedan con prueba de Pro desde hoy (el default se evalúa una vez al agregar la columna).
alter table public.businesses
  add column plan public.plan_tier not null default 'pro',
  add column trial_ends_at timestamptz not null default now() + interval '14 days',
  add column paid_until timestamptz,
  add column suspended_at timestamptz,
  add column suspended_reason text;

-- Administradores de la plataforma: se dan de alta por SQL; la app nunca los toca.
create table public.platform_admins (user_id uuid primary key references auth.users (id) on delete cascade);

create table public.membership_events (
  id bigint generated always as identity primary key,
  business_id uuid not null references public.businesses (id) on delete cascade,
  at timestamptz not null default now(),
  actor uuid,
  action text not null,
  from_plan public.plan_tier,
  to_plan public.plan_tier,
  paid_until timestamptz,
  amount numeric(12, 2),
  note text
);
create index membership_events_business_idx on public.membership_events (business_id, at desc);
alter table public.platform_admins enable row level security;
alter table public.membership_events enable row level security;
revoke all on public.platform_admins, public.membership_events from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Estado calculado
-- ---------------------------------------------------------------------------
-- ends_at: hasta cuándo dura el estado actual con su plan (null si ya es Lite o está suspendida).
create or replace function public.membership(b public.businesses)
returns table (effective_plan public.plan_tier, state text, ends_at timestamptz)
language sql stable set search_path = public as $$
  select
    (case
       when b.suspended_at is not null then b.plan
       when b.plan = 'lite' then 'lite'
       when b.paid_until is null then case when now() < b.trial_ends_at then b.plan else 'lite' end
       when now() <= b.paid_until + interval '3 days' then b.plan
       else 'lite'
     end)::public.plan_tier,
    case
      when b.suspended_at is not null then 'suspendida'
      when b.plan = 'lite' then 'activa'
      when b.paid_until is null then case when now() < b.trial_ends_at then 'prueba' else 'vencida' end
      when now() <= b.paid_until then 'activa'
      when now() <= b.paid_until + interval '3 days' then 'gracia'
      else 'vencida'
    end,
    case
      when b.suspended_at is not null or b.plan = 'lite' then null
      when b.paid_until is null then case when now() < b.trial_ends_at then b.trial_ends_at end
      when now() <= b.paid_until then b.paid_until
      when now() <= b.paid_until + interval '3 days' then b.paid_until + interval '3 days'
    end
$$;

create or replace function public.is_platform_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.platform_admins where user_id = auth.uid())
$$;

-- ¿El plan efectivo del negocio en sesión incluye el módulo? Suspendida: ninguno.
create or replace function public.has_module(p_module text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select p_module = any (pl.modules)
      from public.businesses b
      cross join lateral public.membership(b) m
      join public.plans pl on pl.id = m.effective_plan
     where b.id = public.current_business_id() and m.state <> 'suspendida'
  ), false)
$$;

-- Responde también con la cuenta suspendida: la app necesita el motivo para mostrar la pantalla.
create or replace function public.my_membership() returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'plan', b.plan, 'effectivePlan', m.effective_plan, 'state', m.state,
    'trialEndsAt', b.trial_ends_at, 'paidUntil', b.paid_until,
    'graceEndsAt', b.paid_until + interval '3 days',
    'modules', case when m.state = 'suspendida' then '[]'::json else to_json(pe.modules) end,
    'price', pb.price_monthly, 'suspendedReason', b.suspended_reason)
    from public.businesses b
    cross join lateral public.membership(b) m
    join public.plans pe on pe.id = m.effective_plan
    join public.plans pb on pb.id = b.plan
   where b.id = public.current_business_id()
$$;

-- ---------------------------------------------------------------------------
-- Suspensión: is_member()/is_owner() la exigen, así que RLS y las RPC niegan todo.
-- El perfil propio sigue legible: su política no pasa por is_member().
-- ---------------------------------------------------------------------------
create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select p.role in ('dueno', 'vendedor') and b.suspended_at is null
                     from public.profiles p join public.businesses b on b.id = p.business_id
                    where p.id = auth.uid()), false)
$$;

create or replace function public.is_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select p.role = 'dueno' and b.suspended_at is null
                     from public.profiles p join public.businesses b on b.id = p.business_id
                    where p.id = auth.uid()), false)
$$;

create or replace function public.assert_member() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_member() then
    if exists (select 1 from public.businesses where id = public.current_business_id() and suspended_at is not null) then
      raise exception 'Cuenta suspendida';
    end if;
    raise exception 'No autorizado';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- RPC de dueño (versión de 20261019000200_seguridad.sql): assert_member() primero, para que una cuenta suspendida
-- reciba 'Cuenta suspendida' y no 'Solo el dueño…'.
-- ---------------------------------------------------------------------------
create or replace function public.regenerate_invite_code() returns text
language plpgsql security definer set search_path = public as $$
declare v_code text;
begin
  perform public.assert_member();
  if not public.is_owner() then raise exception 'Solo el dueño puede cambiar el código de invitación'; end if;
  update public.businesses set invite_code = public.generate_invite_code()
   where id = public.current_business_id()
  returning invite_code into v_code;
  return v_code;
end;
$$;

create or replace function public.update_business(p_name text, p_order_prefix text, p_quote_prefix text)
returns public.businesses
language plpgsql security definer set search_path = public as $$
declare
  v public.businesses;
  v_name text := trim(coalesce(p_name, ''));
  v_order text := trim(coalesce(p_order_prefix, ''));
  v_quote text := trim(coalesce(p_quote_prefix, ''));
begin
  perform public.assert_member();
  if not public.is_owner() then raise exception 'Solo el dueño puede editar el negocio'; end if;
  if v_name = '' then raise exception 'El nombre del negocio es obligatorio'; end if;
  if v_order = '' or v_quote = '' then raise exception 'Los prefijos de folio no pueden estar vacíos'; end if;
  if length(v_order) > 10 or length(v_quote) > 10 then raise exception 'Los prefijos de folio admiten hasta 10 caracteres'; end if;
  update public.businesses set name = v_name, order_prefix = v_order, quote_prefix = v_quote
   where id = public.current_business_id()
  returning * into v;
  return v;
end;
$$;

create or replace function public.set_member(p_id uuid, p_role public.app_role, p_branch text)
returns public.profiles
language plpgsql security definer set search_path = public as $$
declare v public.profiles; v_business uuid := public.current_business_id();
begin
  perform public.assert_member();
  if not public.is_owner() then raise exception 'Solo el dueño puede administrar el equipo'; end if;
  if p_id = auth.uid() then raise exception 'No puedes cambiar tu propio rol'; end if;
  if p_role = 'dueno' then raise exception 'Solo puede haber un dueño'; end if;
  if p_branch is not null and not exists (select 1 from public.branches where id = p_branch and business_id = v_business) then
    raise exception 'Sucursal inválida';
  end if;
  update public.profiles set role = p_role, branch = p_branch where id = p_id and business_id = v_business returning * into v;
  if v.id is null then raise exception 'Colaborador no encontrado'; end if;
  return v;
end;
$$;

-- ---------------------------------------------------------------------------
-- Módulos: Mayoreo (cotizaciones) y Finanzas (gastos). Leer cotizaciones sigue permitido: al bajar de plan se conservan.
-- ---------------------------------------------------------------------------
drop policy "equipo actualiza cotizaciones" on public.quotes;
create policy "equipo actualiza cotizaciones" on public.quotes
  for update to authenticated
  using (business_id = (select public.current_business_id()) and public.is_member() and (select public.has_module('mayoreo')))
  with check (business_id = (select public.current_business_id()) and public.is_member() and (select public.has_module('mayoreo')));

-- Gastos: al bajar de plan el dueño sigue leyendo los suyos (las políticas permisivas se suman con OR); escribir exige Finanzas.
drop policy "dueño gestiona gastos" on public.expenses;
create policy "dueño lee gastos" on public.expenses
  for select to authenticated
  using (business_id = (select public.current_business_id()) and public.is_owner());
create policy "dueño escribe gastos" on public.expenses
  for all to authenticated
  using (business_id = (select public.current_business_id()) and public.is_owner() and (select public.has_module('finanzas')))
  with check (business_id = (select public.current_business_id()) and public.is_owner() and (select public.has_module('finanzas')));

-- save_quote (versión de 20261020000200_decisiones.sql) con la validación del módulo.
create or replace function public.save_quote(p jsonb) returns public.quotes
language plpgsql security definer set search_path = public as $$
declare v public.quotes; v_business uuid := public.current_business_id(); v_folio text; v_items jsonb;
begin
  perform public.assert_member();
  if not public.has_module('mayoreo') then raise exception 'Tu plan no incluye Mayoreo'; end if;
  if not exists (select 1 from public.customers where id = p ->> 'customerId' and business_id = v_business) then
    raise exception 'Cliente inválido';
  end if;
  select coalesce(jsonb_agg(x - 'unitCost' order by n), '[]'::jsonb) into v_items
    from jsonb_array_elements(coalesce(p -> 'items', '[]'::jsonb)) with ordinality t(x, n);
  if nullif(p ->> 'id', '') is not null then
    update public.quotes set
      valid_until = (p ->> 'validUntil')::timestamptz, customer_id = p ->> 'customerId', customer_name = p ->> 'customerName',
      items = v_items, tier_id = p ->> 'tierId', subtotal_list = (p ->> 'subtotalList')::numeric,
      discount = (p ->> 'discount')::numeric, subtotal = (p ->> 'subtotal')::numeric, shipping = (p ->> 'shipping')::numeric,
      total = (p ->> 'total')::numeric, deposit_pct = (p ->> 'depositPct')::numeric, status = p ->> 'status', notes = p ->> 'notes'
    where id = p ->> 'id' and business_id = v_business and status <> 'convertida'
    returning * into v;
    if v.id is not null then return v; end if;
    if exists (select 1 from public.quotes where id = p ->> 'id' and business_id = v_business and status = 'convertida') then
      raise exception 'La cotización ya es un pedido';
    end if;
  end if;

  update public.businesses set next_quote_folio = next_quote_folio + 1
   where id = v_business
  returning quote_prefix || lpad((next_quote_folio - 1)::text, 4, '0') into v_folio;

  insert into public.quotes (business_id, folio, valid_until, customer_id, customer_name, items, tier_id, subtotal_list, discount, subtotal,
                             shipping, total, deposit_pct, status, notes)
  values (v_business, v_folio, (p ->> 'validUntil')::timestamptz, p ->> 'customerId',
          p ->> 'customerName', v_items, p ->> 'tierId', (p ->> 'subtotalList')::numeric, (p ->> 'discount')::numeric,
          (p ->> 'subtotal')::numeric, (p ->> 'shipping')::numeric, (p ->> 'total')::numeric, (p ->> 'depositPct')::numeric,
          p ->> 'status', p ->> 'notes')
  returning * into v;
  return v;
end;
$$;

-- convert_quote (versión de 20261019000300_operaciones.sql) con la validación del módulo.
create or replace function public.convert_quote(p_quote text, p_deposit jsonb) returns public.orders
language plpgsql security definer set search_path = public as $$
declare
  q public.quotes; c public.customers; o public.orders;
  v_business uuid := public.current_business_id();
  v_warehouse text;
begin
  perform public.assert_member();
  if not public.has_module('mayoreo') then raise exception 'Tu plan no incluye Mayoreo'; end if;
  select * into q from public.quotes where id = p_quote and business_id = v_business for update;
  if q.id is null then raise exception 'Cotización no encontrada'; end if;
  if q.status = 'convertida' then raise exception 'La cotización ya es un pedido'; end if;
  select id into v_warehouse from public.branches where business_id = v_business and is_warehouse;
  if v_warehouse is null then raise exception 'Configura qué sucursal surte el mayoreo'; end if;
  select * into c from public.customers where id = q.customer_id and business_id = v_business;
  o := public.create_order(jsonb_build_object(
    'channel', 'mayoreo', 'customerId', q.customer_id, 'customerName', q.customer_name, 'branch', v_warehouse,
    'items', q.items, 'shipping', q.shipping, 'tierId', q.tier_id, 'quoteId', q.id,
    'payments', case when coalesce((p_deposit ->> 'amount')::numeric, 0) > 0 then jsonb_build_array(p_deposit) else '[]'::jsonb end,
    'seller', (select name from public.profiles where id = auth.uid()),
    'shippingInfo', case when c.id is null then null else jsonb_build_object('city', c.city || ', ' || c.state) end
  ));
  update public.quotes set status = 'convertida', order_id = o.id where id = q.id and business_id = v_business;
  return o;
end;
$$;

-- ---------------------------------------------------------------------------
-- Administración de la plataforma (cobro manual)
-- ---------------------------------------------------------------------------
create or replace function public.assert_platform_admin() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then raise exception 'Solo administradores de la plataforma'; end if;
end;
$$;

create or replace function public.admin_businesses()
returns table (id uuid, name text, owner_name text, owner_email text, plan public.plan_tier, effective_plan public.plan_tier,
               state text, ends_at timestamptz, trial_ends_at timestamptz, paid_until timestamptz, suspended_at timestamptz, suspended_reason text,
               members int, orders_30d int, created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.assert_platform_admin();
  return query
    select b.id, b.name, o.name, o.email, b.plan, m.effective_plan, m.state, m.ends_at, b.trial_ends_at, b.paid_until, b.suspended_at,
           b.suspended_reason,
           (select count(*)::int from public.profiles p where p.business_id = b.id and p.role in ('dueno', 'vendedor')),
           (select count(*)::int from public.orders r where r.business_id = b.id and r.date > now() - interval '30 days'),
           b.created_at
      from public.businesses b
      cross join lateral public.membership(b) m
      left join public.profiles o on o.business_id = b.id and o.role = 'dueno'
     order by b.created_at desc;
end;
$$;

-- Mejora o degrada el plan; con p_months > 0 también marca el pago. Lite no lleva vencimiento.
create or replace function public.admin_set_plan(p_business uuid, p_plan public.plan_tier, p_months int default 0,
                                                 p_amount numeric default 0, p_note text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare b public.businesses; v_paid timestamptz;
begin
  perform public.assert_platform_admin();
  if p_months is null or p_months < 0 then raise exception 'Meses inválidos'; end if;
  select * into b from public.businesses where id = p_business for update;
  if b.id is null then raise exception 'Negocio no encontrado'; end if;
  -- Sin periodo pagado ni prueba vigente, mejorar sin pago no surte efecto: el estado seguiría en Lite.
  if p_plan <> 'lite' and p_months = 0
     and not coalesce(b.paid_until > now(), b.trial_ends_at > now(), false) then
    raise exception 'Registra al menos un mes de pago para mejorar el plan';
  end if;
  v_paid := case when p_plan = 'lite' then null
                 when p_months > 0 then greatest(b.paid_until, now()) + make_interval(months => p_months)
                 else b.paid_until end;
  update public.businesses set plan = p_plan, paid_until = v_paid where id = p_business;
  insert into public.membership_events (business_id, actor, action, from_plan, to_plan, paid_until, amount, note)
  values (p_business, auth.uid(), case when p_plan = 'lite' then 'degradar' else 'plan' end, b.plan, p_plan, v_paid,
          nullif(p_amount, 0), p_note);
end;
$$;

-- El nuevo periodo corre desde el pago (o desde el vencimiento si aún no vence), sin cargos extra.
create or replace function public.admin_mark_paid(p_business uuid, p_months int, p_amount numeric, p_note text)
returns void
language plpgsql security definer set search_path = public as $$
declare b public.businesses; v_paid timestamptz;
begin
  perform public.assert_platform_admin();
  if p_months is null or p_months < 1 then raise exception 'Meses inválidos'; end if;
  select * into b from public.businesses where id = p_business for update;
  if b.id is null then raise exception 'Negocio no encontrado'; end if;
  if b.plan = 'lite' then raise exception 'Lite es gratis: mejora el plan primero'; end if;
  v_paid := greatest(b.paid_until, now()) + make_interval(months => p_months);
  update public.businesses set paid_until = v_paid where id = p_business;
  insert into public.membership_events (business_id, actor, action, from_plan, to_plan, paid_until, amount, note)
  values (p_business, auth.uid(), 'pago', b.plan, b.plan, v_paid, nullif(p_amount, 0), p_note);
end;
$$;

create or replace function public.admin_suspend(p_business uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.assert_platform_admin();
  update public.businesses set suspended_at = now(), suspended_reason = nullif(trim(p_reason), '') where id = p_business;
  if not found then raise exception 'Negocio no encontrado'; end if;
  insert into public.membership_events (business_id, actor, action, note) values (p_business, auth.uid(), 'suspender', p_reason);
end;
$$;

create or replace function public.admin_reactivate(p_business uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.assert_platform_admin();
  update public.businesses set suspended_at = null, suspended_reason = null where id = p_business;
  if not found then raise exception 'Negocio no encontrado'; end if;
  insert into public.membership_events (business_id, actor, action) values (p_business, auth.uid(), 'reactivar');
end;
$$;

create or replace function public.admin_events(p_business uuid)
returns table (id bigint, at timestamptz, actor_email text, action text, from_plan public.plan_tier, to_plan public.plan_tier,
               paid_until timestamptz, amount numeric, note text)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.assert_platform_admin();
  return query
    select e.id, e.at, u.email::text, e.action, e.from_plan, e.to_plan, e.paid_until, e.amount, e.note
      from public.membership_events e left join auth.users u on u.id = e.actor
     where e.business_id = p_business
     order by e.at desc, e.id desc;
end;
$$;

-- ---------------------------------------------------------------------------
-- Permisos de ejecución: nada para anon. membership() y assert_platform_admin() son internas.
-- ---------------------------------------------------------------------------
revoke execute on function
  public.membership(public.businesses), public.is_platform_admin(), public.has_module(text), public.my_membership(),
  public.assert_platform_admin(), public.admin_businesses(),
  public.admin_set_plan(uuid, public.plan_tier, int, numeric, text), public.admin_mark_paid(uuid, int, numeric, text),
  public.admin_suspend(uuid, text), public.admin_reactivate(uuid), public.admin_events(uuid)
  from public, anon, authenticated;
grant execute on function
  public.is_platform_admin(), public.has_module(text), public.my_membership(), public.admin_businesses(),
  public.admin_set_plan(uuid, public.plan_tier, int, numeric, text), public.admin_mark_paid(uuid, int, numeric, text),
  public.admin_suspend(uuid, text), public.admin_reactivate(uuid), public.admin_events(uuid)
  to authenticated;

commit;


-- -----------------------------------------------------------------------------
-- 20261021000200_mayoreo_activo.sql
-- -----------------------------------------------------------------------------
begin;

-- Mayoreo nace activo: el plan (has_module) es lo que decide si el negocio lo ve.
-- Misma definición que 20261019000100_esquema.sql; solo cambia "enabled" de false a true.
create or replace function public.seed_business_defaults(p_business uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into public.branches (business_id, name, short, pos, is_warehouse, sort)
  select p_business, 'Sucursal principal', 'Principal', true, true, 0
  where not exists (select 1 from public.branches where business_id = p_business);

  insert into public.settings (business_id, key, value) values
    (p_business, 'profile', '{
      "legalName": "", "phone": "", "email": "", "instagram": "", "web": "", "city": "", "address": "",
      "ticketFooter": "¡Gracias por tu compra!", "logoUrl": null, "accentColor": null
    }'::jsonb),
    (p_business, 'catalog', '{
      "categories": ["Blusas", "Camisas", "Playeras", "Polos", "Pantalones", "Jeans", "Vestidos", "Faldas", "Shorts", "Chamarras y suéteres", "Accesorios"],
      "sizePresets": [
        { "name": "Ropa S–XL", "sizes": ["S", "M", "L", "XL"] },
        { "name": "Ropa XS–XXL", "sizes": ["XS", "S", "M", "L", "XL", "XXL"] },
        { "name": "Pantalón 28–36", "sizes": ["28", "30", "32", "34", "36"] },
        { "name": "Unitalla", "sizes": ["Única"] }
      ],
      "sizeCurve": {}
    }'::jsonb),
    (p_business, 'sales', '{
      "channels": ["tienda", "web", "instagram", "whatsapp"],
      "carriers": ["Estafeta", "FedEx", "DHL", "Paquetexpress", "J&T"],
      "paymentFees": { "efectivo": 0, "transferencia": 0, "tarjeta": 0.036, "mercadopago": 0.0406, "paypal": 0.0458 }
    }'::jsonb),
    (p_business, 'wholesale', '{
      "enabled": true,
      "tiers": [ { "id": "lista", "name": "Precio de lista", "minPieces": 1, "discount": 0, "description": "Precio de lista" } ],
      "distributorCustomerMin": 0,
      "depositPct": 0,
      "freeShippingFrom": 0,
      "flatShipping": 0,
      "validityDays": 7,
      "packages": [],
      "bank": { "bank": "", "holder": "", "clabe": "" }
    }'::jsonb)
  on conflict (business_id, key) do nothing;
end;
$$;

-- Negocios existentes.
update public.settings set value = jsonb_set(value, '{enabled}', 'true') where key = 'wholesale';

commit;


-- -----------------------------------------------------------------------------
-- 20261025000100_plan_unico.sql
-- -----------------------------------------------------------------------------
begin;

-- Boutique ERP · Un solo plan con todo el sistema
-- · Sin Lite/Plus/Pro: el negocio usa todos los módulos mientras esté en prueba, activa o en gracia.
-- · Al vencer (prueba sin pago o gracia agotada) la cuenta se bloquea igual que una suspendida: la base niega todo
--   salvo el perfil propio y my_membership, y la app muestra la pantalla de pago. Nada se borra.
-- · Los precios (mensualidad y alta) viven en la app (src/lib/constants.ts); el cobro sigue siendo manual con admin_mark_paid.

-- ---------------------------------------------------------------------------
-- Módulos fuera: políticas y RPC vuelven a sus versiones sin has_module()
-- ---------------------------------------------------------------------------
drop policy "equipo actualiza cotizaciones" on public.quotes;
create policy "equipo actualiza cotizaciones" on public.quotes
  for update to authenticated
  using (business_id = (select public.current_business_id()) and public.is_member())
  with check (business_id = (select public.current_business_id()) and public.is_member());

drop policy "dueño lee gastos" on public.expenses;
drop policy "dueño escribe gastos" on public.expenses;
create policy "dueño gestiona gastos" on public.expenses
  for all to authenticated
  using (business_id = (select public.current_business_id()) and public.is_owner())
  with check (business_id = (select public.current_business_id()) and public.is_owner());

-- save_quote (versión de 20261021000100_membresias.sql) sin la validación del módulo.
create or replace function public.save_quote(p jsonb) returns public.quotes
language plpgsql security definer set search_path = public as $$
declare v public.quotes; v_business uuid := public.current_business_id(); v_folio text; v_items jsonb;
begin
  perform public.assert_member();
  if not exists (select 1 from public.customers where id = p ->> 'customerId' and business_id = v_business) then
    raise exception 'Cliente inválido';
  end if;
  select coalesce(jsonb_agg(x - 'unitCost' order by n), '[]'::jsonb) into v_items
    from jsonb_array_elements(coalesce(p -> 'items', '[]'::jsonb)) with ordinality t(x, n);
  if nullif(p ->> 'id', '') is not null then
    update public.quotes set
      valid_until = (p ->> 'validUntil')::timestamptz, customer_id = p ->> 'customerId', customer_name = p ->> 'customerName',
      items = v_items, tier_id = p ->> 'tierId', subtotal_list = (p ->> 'subtotalList')::numeric,
      discount = (p ->> 'discount')::numeric, subtotal = (p ->> 'subtotal')::numeric, shipping = (p ->> 'shipping')::numeric,
      total = (p ->> 'total')::numeric, deposit_pct = (p ->> 'depositPct')::numeric, status = p ->> 'status', notes = p ->> 'notes'
    where id = p ->> 'id' and business_id = v_business and status <> 'convertida'
    returning * into v;
    if v.id is not null then return v; end if;
    if exists (select 1 from public.quotes where id = p ->> 'id' and business_id = v_business and status = 'convertida') then
      raise exception 'La cotización ya es un pedido';
    end if;
  end if;

  update public.businesses set next_quote_folio = next_quote_folio + 1
   where id = v_business
  returning quote_prefix || lpad((next_quote_folio - 1)::text, 4, '0') into v_folio;

  insert into public.quotes (business_id, folio, valid_until, customer_id, customer_name, items, tier_id, subtotal_list, discount, subtotal,
                             shipping, total, deposit_pct, status, notes)
  values (v_business, v_folio, (p ->> 'validUntil')::timestamptz, p ->> 'customerId',
          p ->> 'customerName', v_items, p ->> 'tierId', (p ->> 'subtotalList')::numeric, (p ->> 'discount')::numeric,
          (p ->> 'subtotal')::numeric, (p ->> 'shipping')::numeric, (p ->> 'total')::numeric, (p ->> 'depositPct')::numeric,
          p ->> 'status', p ->> 'notes')
  returning * into v;
  return v;
end;
$$;

-- convert_quote (versión de 20261021000100_membresias.sql) sin la validación del módulo.
create or replace function public.convert_quote(p_quote text, p_deposit jsonb) returns public.orders
language plpgsql security definer set search_path = public as $$
declare
  q public.quotes; c public.customers; o public.orders;
  v_business uuid := public.current_business_id();
  v_warehouse text;
begin
  perform public.assert_member();
  select * into q from public.quotes where id = p_quote and business_id = v_business for update;
  if q.id is null then raise exception 'Cotización no encontrada'; end if;
  if q.status = 'convertida' then raise exception 'La cotización ya es un pedido'; end if;
  select id into v_warehouse from public.branches where business_id = v_business and is_warehouse;
  if v_warehouse is null then raise exception 'Configura qué sucursal surte el mayoreo'; end if;
  select * into c from public.customers where id = q.customer_id and business_id = v_business;
  o := public.create_order(jsonb_build_object(
    'channel', 'mayoreo', 'customerId', q.customer_id, 'customerName', q.customer_name, 'branch', v_warehouse,
    'items', q.items, 'shipping', q.shipping, 'tierId', q.tier_id, 'quoteId', q.id,
    'payments', case when coalesce((p_deposit ->> 'amount')::numeric, 0) > 0 then jsonb_build_array(p_deposit) else '[]'::jsonb end,
    'seller', (select name from public.profiles where id = auth.uid()),
    'shippingInfo', case when c.id is null then null else jsonb_build_object('city', c.city || ', ' || c.state) end
  ));
  update public.quotes set status = 'convertida', order_id = o.id where id = q.id and business_id = v_business;
  return o;
end;
$$;

drop function public.has_module(text);
drop function public.admin_set_plan(uuid, public.plan_tier, int, numeric, text);

-- ---------------------------------------------------------------------------
-- Estado calculado sin plan
-- ---------------------------------------------------------------------------
drop function public.membership(public.businesses);
create function public.membership(b public.businesses)
returns table (state text, ends_at timestamptz)
language sql stable set search_path = public as $$
  select
    case
      when b.suspended_at is not null then 'suspendida'
      when b.paid_until is null then case when now() < b.trial_ends_at then 'prueba' else 'vencida' end
      when now() <= b.paid_until then 'activa'
      when now() <= b.paid_until + interval '3 days' then 'gracia'
      else 'vencida'
    end,
    case
      when b.suspended_at is not null then null
      when b.paid_until is null then case when now() < b.trial_ends_at then b.trial_ends_at end
      when now() <= b.paid_until then b.paid_until
      when now() <= b.paid_until + interval '3 days' then b.paid_until + interval '3 days'
    end
$$;
revoke execute on function public.membership(public.businesses) from public, anon, authenticated;

-- Vencida o suspendida: is_member()/is_owner() fallan, así que RLS y las RPC niegan todo.
create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select p.role in ('dueno', 'vendedor') and m.state not in ('vencida', 'suspendida')
                     from public.profiles p join public.businesses b on b.id = p.business_id
                     cross join lateral public.membership(b) m
                    where p.id = auth.uid()), false)
$$;

create or replace function public.is_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select p.role = 'dueno' and m.state not in ('vencida', 'suspendida')
                     from public.profiles p join public.businesses b on b.id = p.business_id
                     cross join lateral public.membership(b) m
                    where p.id = auth.uid()), false)
$$;

-- La app reconoce estos dos mensajes y vuelve a cargar para mostrar la pantalla de pago.
create or replace function public.assert_member() returns void
language plpgsql stable security definer set search_path = public as $$
declare v_state text;
begin
  if not public.is_member() then
    select m.state into v_state
      from public.businesses b cross join lateral public.membership(b) m
     where b.id = public.current_business_id();
    if v_state = 'suspendida' then raise exception 'Cuenta suspendida'; end if;
    if v_state = 'vencida' then raise exception 'Membresía vencida'; end if;
    raise exception 'No autorizado';
  end if;
end;
$$;

-- Responde también con la cuenta bloqueada: la app necesita el estado y el motivo para la pantalla de pago.
create or replace function public.my_membership() returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'state', m.state, 'trialEndsAt', b.trial_ends_at, 'paidUntil', b.paid_until,
    'graceEndsAt', b.paid_until + interval '3 days', 'suspendedReason', b.suspended_reason)
    from public.businesses b
    cross join lateral public.membership(b) m
   where b.id = public.current_business_id()
$$;

-- ---------------------------------------------------------------------------
-- Administración de la plataforma
-- ---------------------------------------------------------------------------
drop function public.admin_businesses();
create function public.admin_businesses()
returns table (id uuid, name text, owner_name text, owner_email text, state text, ends_at timestamptz, trial_ends_at timestamptz,
               paid_until timestamptz, suspended_at timestamptz, suspended_reason text, members int, orders_30d int, created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.assert_platform_admin();
  return query
    select b.id, b.name, o.name, o.email, m.state, m.ends_at, b.trial_ends_at, b.paid_until, b.suspended_at, b.suspended_reason,
           (select count(*)::int from public.profiles p where p.business_id = b.id and p.role in ('dueno', 'vendedor')),
           (select count(*)::int from public.orders r where r.business_id = b.id and r.date > now() - interval '30 days'),
           b.created_at
      from public.businesses b
      cross join lateral public.membership(b) m
      left join public.profiles o on o.business_id = b.id and o.role = 'dueno'
     order by b.created_at desc;
end;
$$;

-- El nuevo periodo corre desde el pago (o desde el vencimiento si aún no vence), sin cargos extra.
create or replace function public.admin_mark_paid(p_business uuid, p_months int, p_amount numeric, p_note text)
returns void
language plpgsql security definer set search_path = public as $$
declare b public.businesses; v_paid timestamptz;
begin
  perform public.assert_platform_admin();
  if p_months is null or p_months < 1 then raise exception 'Meses inválidos'; end if;
  select * into b from public.businesses where id = p_business for update;
  if b.id is null then raise exception 'Negocio no encontrado'; end if;
  v_paid := greatest(b.paid_until, now()) + make_interval(months => p_months);
  update public.businesses set paid_until = v_paid where id = p_business;
  insert into public.membership_events (business_id, actor, action, paid_until, amount, note)
  values (p_business, auth.uid(), 'pago', v_paid, nullif(p_amount, 0), p_note);
end;
$$;

drop function public.admin_events(uuid);
alter table public.membership_events drop column from_plan, drop column to_plan;
create function public.admin_events(p_business uuid)
returns table (id bigint, at timestamptz, actor_email text, action text, paid_until timestamptz, amount numeric, note text)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.assert_platform_admin();
  return query
    select e.id, e.at, u.email::text, e.action, e.paid_until, e.amount, e.note
      from public.membership_events e left join auth.users u on u.id = e.actor
     where e.business_id = p_business
     order by e.at desc, e.id desc;
end;
$$;

-- Las funciones recreadas nacen ejecutables por todos: mismos permisos que en 20261021000100_membresias.sql.
revoke execute on function public.admin_businesses(), public.admin_events(uuid) from public, anon, authenticated;
grant execute on function public.admin_businesses(), public.admin_events(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Catálogo de planes fuera
-- ---------------------------------------------------------------------------
alter table public.businesses drop column plan;
drop table public.plans;
drop type public.plan_tier;

commit;


-- -----------------------------------------------------------------------------
-- 20261025000200_datos_de_cobro.sql
-- -----------------------------------------------------------------------------
begin;

-- Boutique ERP · Precios y datos de cobro de la plataforma en la base
-- · Una sola fila; solo el administrador de la plataforma la lee y la edita (desde /admin).
-- · Los negocios la reciben dentro de my_membership(), con sesión iniciada y también con la cuenta bloqueada.

create table public.platform_settings (
  id boolean primary key default true check (id),
  price_monthly numeric(12, 2) not null default 1199 check (price_monthly >= 0),
  price_setup numeric(12, 2) not null default 3599 check (price_setup >= 0),
  bank text not null default '',
  clabe text not null default '' check (clabe ~ '^([0-9]{18})?$'),
  holder text not null default '',
  whatsapp text not null default ''
);
insert into public.platform_settings default values;

alter table public.platform_settings enable row level security;
revoke all on public.platform_settings from anon, authenticated;
grant select, update on public.platform_settings to authenticated;
create policy "administrador lee el cobro" on public.platform_settings
  for select to authenticated using ((select public.is_platform_admin()));
create policy "administrador edita el cobro" on public.platform_settings
  for update to authenticated using ((select public.is_platform_admin())) with check ((select public.is_platform_admin()));

-- my_membership (versión de 20261025000100_plan_unico.sql) con lo que hay que pagar y a dónde.
create or replace function public.my_membership() returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'state', m.state, 'trialEndsAt', b.trial_ends_at, 'paidUntil', b.paid_until,
    'graceEndsAt', b.paid_until + interval '3 days', 'suspendedReason', b.suspended_reason,
    'priceMonthly', s.price_monthly, 'priceSetup', s.price_setup,
    'payment', json_build_object('bank', s.bank, 'clabe', s.clabe, 'holder', s.holder, 'whatsapp', s.whatsapp))
    from public.businesses b
    cross join lateral public.membership(b) m
    cross join public.platform_settings s
   where b.id = public.current_business_id()
$$;

commit;


-- -----------------------------------------------------------------------------
-- 20261027000100_revision_de_negocios.sql
-- -----------------------------------------------------------------------------
begin;

-- Boutique ERP · Alta de negocios con revisión
-- · Sin SMTP no se confirma el correo: cada negocio nuevo espera a que el administrador de la plataforma lo acepte.
-- · En revisión o rechazado se bloquea igual que uno suspendido (is_member()/is_owner()); la app muestra la pantalla de espera.
-- · Rechazar no borra nada: usa suspended_at/suspended_reason y se puede aceptar después.
-- · La prueba corre desde que se acepta, no desde el registro.

-- null = en revisión. Los negocios que ya existen quedan aceptados.
alter table public.businesses add column approved_at timestamptz;
update public.businesses set approved_at = created_at;

-- membership (versión de 20261025000100_plan_unico.sql) con los estados de la revisión.
create or replace function public.membership(b public.businesses)
returns table (state text, ends_at timestamptz)
language sql stable set search_path = public as $$
  select
    case
      when b.approved_at is null then case when b.suspended_at is null then 'revision' else 'rechazada' end
      when b.suspended_at is not null then 'suspendida'
      when b.paid_until is null then case when now() < b.trial_ends_at then 'prueba' else 'vencida' end
      when now() <= b.paid_until then 'activa'
      when now() <= b.paid_until + interval '3 days' then 'gracia'
      else 'vencida'
    end,
    case
      when b.approved_at is null or b.suspended_at is not null then null
      when b.paid_until is null then case when now() < b.trial_ends_at then b.trial_ends_at end
      when now() <= b.paid_until then b.paid_until
      when now() <= b.paid_until + interval '3 days' then b.paid_until + interval '3 days'
    end
$$;

-- Solo los estados con acceso: cualquier estado nuevo nace bloqueado.
create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select p.role in ('dueno', 'vendedor') and m.state in ('prueba', 'activa', 'gracia')
                     from public.profiles p join public.businesses b on b.id = p.business_id
                     cross join lateral public.membership(b) m
                    where p.id = auth.uid()), false)
$$;

create or replace function public.is_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select p.role = 'dueno' and m.state in ('prueba', 'activa', 'gracia')
                     from public.profiles p join public.businesses b on b.id = p.business_id
                     cross join lateral public.membership(b) m
                    where p.id = auth.uid()), false)
$$;

create or replace function public.assert_member() returns void
language plpgsql stable security definer set search_path = public as $$
declare v_state text;
begin
  if not public.is_member() then
    select m.state into v_state
      from public.businesses b cross join lateral public.membership(b) m
     where b.id = public.current_business_id();
    if v_state = 'revision' then raise exception 'Cuenta en revisión'; end if;
    if v_state = 'rechazada' then raise exception 'Solicitud rechazada'; end if;
    if v_state = 'suspendida' then raise exception 'Cuenta suspendida'; end if;
    if v_state = 'vencida' then raise exception 'Membresía vencida'; end if;
    raise exception 'No autorizado';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Administración: aceptar o rechazar solicitudes
-- ---------------------------------------------------------------------------
-- También acepta una solicitud rechazada; la prueba vuelve a su duración completa desde hoy.
create function public.admin_approve(p_business uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.assert_platform_admin();
  update public.businesses set approved_at = now(), trial_ends_at = default, suspended_at = null, suspended_reason = null
   where id = p_business and approved_at is null;
  if not found then raise exception 'El negocio no está en revisión'; end if;
  insert into public.membership_events (business_id, actor, action) values (p_business, auth.uid(), 'aceptar');
end;
$$;

create function public.admin_reject(p_business uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.assert_platform_admin();
  update public.businesses set suspended_at = now(), suspended_reason = nullif(trim(p_reason), '')
   where id = p_business and approved_at is null;
  if not found then raise exception 'El negocio no está en revisión'; end if;
  insert into public.membership_events (business_id, actor, action, note) values (p_business, auth.uid(), 'rechazar', p_reason);
end;
$$;

revoke execute on function public.admin_approve(uuid), public.admin_reject(uuid, text) from public, anon, authenticated;
grant execute on function public.admin_approve(uuid), public.admin_reject(uuid, text) to authenticated;

commit;


-- -----------------------------------------------------------------------------
-- 20261101000100_create_order_seguro.sql
-- -----------------------------------------------------------------------------
begin;

-- create_order deja de confiar en lo que manda el navegador:
--  * vendedor: siempre el nombre del perfil de auth.uid() (se ignora p.seller);
--  * estado: se deriva de los pagos; la única excepción es 'entregado' en mostrador ('tienda') ya pagado (POS);
--  * precio: quien no es dueño no vende debajo del precio de catálogo (o del nivel de mayoreo guardado en settings);
--  * NaN e infinitos se rechazan (en Postgres NaN es mayor que todo y se saltaría el mínimo).
-- La regla del descuento no cambia. Es la definición de 20261020000200_decisiones.sql con esos cambios;
-- create or replace conserva los permisos EXECUTE vigentes.
-- p: { channel, customerId, customerName, branch, items[], discount, shipping, payments[], status?,
--      shippingInfo, notes, pickup, quoteId, tierId, seller }  (status y seller solo se leen como se explica arriba)
create or replace function public.create_order(p jsonb) returns public.orders
language plpgsql security definer set search_path = public as $$
declare
  v public.orders;
  v_business uuid := public.current_business_id();
  v_owner boolean := public.is_owner();
  it jsonb;
  cur int;
  br text := p ->> 'branch';
  v_customer text := nullif(p ->> 'customerId', '');
  v_subtotal numeric := 0;
  v_discount numeric := coalesce((p ->> 'discount')::numeric, 0);
  v_shipping numeric := coalesce((p ->> 'shipping')::numeric, 0);
  v_total numeric;
  v_payments jsonb;
  v_paid numeric;
  v_folio text;
  v_my_branch text;
  v_items jsonb;
  v_costs jsonb := '{}'::jsonb;
  v_seller text;
  v_status text;
  v_tier jsonb;
  v_price numeric;
  v_catalog numeric;
  v_min numeric;
  v_disc numeric;
begin
  perform public.assert_member();
  if jsonb_array_length(coalesce(p -> 'items', '[]'::jsonb)) = 0 then raise exception 'El pedido no tiene productos'; end if;
  if not exists (select 1 from public.branches where id = br and business_id = v_business) then raise exception 'Sucursal inválida'; end if;
  if v_customer is not null and not exists (select 1 from public.customers where id = v_customer and business_id = v_business) then
    raise exception 'Cliente inválido';
  end if;

  -- abs(x) >= 'Infinity' es verdadero para NaN e infinitos (NaN es mayor que todo en numeric)
  if abs(v_discount) >= 'Infinity'::numeric then raise exception 'Descuento inválido'; end if;
  if abs(v_shipping) >= 'Infinity'::numeric then raise exception 'Envío inválido'; end if;
  if exists (select 1 from jsonb_array_elements(coalesce(p -> 'payments', '[]'::jsonb)) x
              where abs((x ->> 'amount')::numeric) >= 'Infinity'::numeric) then
    raise exception 'Monto de pago inválido';
  end if;

  -- Los vendedores solo pueden vender en mostrador de su sucursal asignada
  if p ->> 'channel' = 'tienda' and not v_owner then
    select branch into v_my_branch from public.profiles where id = auth.uid();
    if br is distinct from v_my_branch then
      raise exception 'Solo puedes vender en tu sucursal asignada';
    end if;
  end if;

  -- El nivel de mayoreo se lee de la configuración del negocio, nunca del payload
  if not v_owner and nullif(p ->> 'tierId', '') is not null then
    select t into v_tier
      from public.settings s, jsonb_array_elements(coalesce(s.value -> 'tiers', '[]'::jsonb)) t
     where s.business_id = v_business and s.key = 'wholesale' and t ->> 'id' = p ->> 'tierId';
    if v_tier is null then raise exception 'Nivel de mayoreo inválido'; end if;
    v_disc := coalesce((v_tier ->> 'discount')::numeric, 0);
  end if;

  select coalesce(jsonb_agg(x - 'unitCost' order by n), '[]'::jsonb) into v_items
    from jsonb_array_elements(p -> 'items') with ordinality t(x, n);

  -- Orden fijo de bloqueo para evitar interbloqueos entre ventas simultáneas
  for it in select value from jsonb_array_elements(p -> 'items') order by value ->> 'variantKey' loop
    if (it ->> 'qty')::int <= 0 then raise exception 'Cantidad inválida'; end if;
    v_price := coalesce((it ->> 'unitPrice')::numeric, -1);
    if v_price < 0 or abs(v_price) >= 'Infinity'::numeric then raise exception 'Precio inválido'; end if;
    if not v_owner then
      select pr.price into v_catalog
        from public.stock s join public.products pr on pr.id = s.product_id
       where s.variant_key = it ->> 'variantKey' and s.business_id = v_business
       limit 1;
      -- Mismo cálculo que tierPrice en src/lib/wholesale.ts. Si la variante no existe v_min es null y falla abajo por existencia.
      v_min := case when v_disc > 0 then round(v_catalog * (1 - v_disc) / 5) * 5 else v_catalog end;
      if v_price < v_min then raise exception 'Precio menor al de catálogo: solo el dueño puede cambiarlo'; end if;
    end if;
    select qty into cur from public.stock
     where variant_key = it ->> 'variantKey' and branch = br and business_id = v_business for update;
    if coalesce(cur, 0) < (it ->> 'qty')::int then
      raise exception 'Sin existencia suficiente: % % talla % (hay %)', it ->> 'name', it ->> 'color', it ->> 'size', coalesce(cur, 0);
    end if;
    update public.stock set qty = qty - (it ->> 'qty')::int
     where variant_key = it ->> 'variantKey' and branch = br and business_id = v_business;
    v_subtotal := v_subtotal + (it ->> 'qty')::int * v_price;
    v_costs := v_costs || jsonb_build_object(it ->> 'variantKey', coalesce(
      (select pc.cost from public.stock s join public.product_costs pc on pc.product_id = s.product_id
        where s.variant_key = it ->> 'variantKey' and s.branch = br and s.business_id = v_business), 0));
  end loop;

  if v_discount < 0 or v_discount > v_subtotal then raise exception 'Descuento inválido'; end if;
  if v_shipping < 0 then raise exception 'Envío inválido'; end if;
  v_total := v_subtotal - v_discount + v_shipping;
  select coalesce(jsonb_agg(x || jsonb_build_object('id', gen_random_uuid()::text, 'date', now())), '[]'::jsonb)
    into v_payments
  from jsonb_array_elements(coalesce(p -> 'payments', '[]'::jsonb)) x
  where (x ->> 'amount')::numeric > 0;
  select coalesce(sum((x ->> 'amount')::numeric), 0) into v_paid from jsonb_array_elements(v_payments) x;
  if v_paid > v_total then raise exception 'Los pagos exceden el total del pedido'; end if;

  select name into v_seller from public.profiles where id = auth.uid();
  v_status := case
    when v_paid >= v_total and p ->> 'channel' = 'tienda' and p ->> 'status' = 'entregado' then 'entregado'
    when v_paid >= v_total then 'pagado'
    when v_paid > 0 then 'apartado'
    else 'pendiente'
  end;

  -- Folio consecutivo del negocio
  update public.businesses set next_order_folio = next_order_folio + 1
   where id = v_business
  returning order_prefix || (next_order_folio - 1)::text into v_folio;

  insert into public.orders (business_id, folio, channel, customer_id, customer_name, branch, items, subtotal, discount, shipping, total,
                             payments, status, shipping_info, notes, pickup, quote_id, tier_id, seller)
  values (
    v_business, v_folio, p ->> 'channel', v_customer, p ->> 'customerName', br, v_items,
    v_subtotal, v_discount, v_shipping, v_total, v_payments,
    v_status,
    p -> 'shippingInfo', p ->> 'notes', coalesce((p ->> 'pickup')::boolean, false), p ->> 'quoteId', p ->> 'tierId', v_seller
  )
  returning * into v;

  insert into public.order_costs (order_id, business_id, costs) values (v.id, v_business, v_costs);

  insert into public.movements (business_id, type, product_id, variant_key, branch, qty, ref)
  select v_business, 'venta', s.product_id, s.variant_key, br, -(x ->> 'qty')::int, v_folio
  from jsonb_array_elements(p -> 'items') x
  join public.stock s on s.variant_key = x ->> 'variantKey' and s.branch = br and s.business_id = v_business;

  return v;
end;
$$;

commit;


-- -----------------------------------------------------------------------------
-- 20261102000100_roles_restaurante.sql
-- -----------------------------------------------------------------------------
begin;

-- Suite multi-negocio · fase 1 (1/2): roles del giro Restaurante.
-- Va aparte: un valor nuevo de enum no se puede usar dentro de la transacción que lo agrega.
alter type public.app_role add value if not exists 'mesero';
alter type public.app_role add value if not exists 'cajero';
alter type public.app_role add value if not exists 'cocina';

commit;


-- -----------------------------------------------------------------------------
-- 20261102000101_multinegocio.sql
-- -----------------------------------------------------------------------------
begin;

-- Suite multi-negocio · fase 1 (2/2): cuenta del dueño, giro y membresías por negocio.
-- · profiles guarda a la persona y su negocio activo; business_members guarda el puesto en cada negocio.
-- · current_business_id() sigue siendo la llave de todo el RLS: ahora sale del negocio activo.
-- · El registro sin código crea solo el perfil; el negocio se crea después con create_business().
-- Requiere 20261102000100_roles_restaurante.sql (roles mesero, cajero y cocina).

-- ---------------------------------------------------------------------------
-- Giro
-- ---------------------------------------------------------------------------
alter table public.businesses
  add column kind text not null default 'boutique' check (kind in ('boutique', 'restaurante'));

-- ---------------------------------------------------------------------------
-- Membresías: de profiles a business_members
-- ---------------------------------------------------------------------------
create table public.business_members (
  user_id uuid not null references public.profiles (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  role public.app_role not null default 'pendiente',
  branch text references public.branches (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (user_id, business_id)
);
create index business_members_business_idx on public.business_members (business_id);
create unique index business_members_un_dueno on public.business_members (business_id) where role = 'dueno';

alter table public.business_members enable row level security;
revoke all on public.business_members from anon, authenticated;
grant select on public.business_members to authenticated;

insert into public.business_members (user_id, business_id, role, branch, created_at)
select id, business_id, role, branch, created_at from public.profiles;

alter table public.profiles add column active_business_id uuid references public.businesses (id) on delete set null;
update public.profiles set active_business_id = business_id;

-- Nadie se pierde: si algo no coincide la migración entera se revierte.
do $$
declare n_profiles int; n_members int; n_diff int;
begin
  select count(*) into n_profiles from public.profiles;
  select count(*) into n_members from public.business_members;
  select count(*) into n_diff from public.profiles p
   where p.active_business_id is distinct from p.business_id
      or not exists (select 1 from public.business_members m
                      where m.user_id = p.id and m.business_id = p.business_id
                        and m.role = p.role and m.branch is not distinct from p.branch and m.created_at = p.created_at);
  if n_profiles <> n_members or n_diff > 0 then
    raise exception 'Migración de perfiles incompleta: % perfiles, % membresías, % sin coincidir', n_profiles, n_members, n_diff;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Funciones de acceso (versión de 20261027000100_revision_de_negocios.sql, ahora sobre business_members)
-- ---------------------------------------------------------------------------
-- Solo con membresía aprobada (cualquier rol salvo pendiente) en el negocio activo.
create or replace function public.current_business_id() returns uuid
language sql stable security definer set search_path = public as $$
  select p.active_business_id
    from public.profiles p
    join public.business_members m on m.user_id = p.id and m.business_id = p.active_business_id
   where p.id = auth.uid() and m.role <> 'pendiente'
$$;

-- Rol en el negocio activo si el cobro lo deja entrar (prueba, activa o gracia); null si no.
create function public.member_role() returns public.app_role
language sql stable security definer set search_path = public as $$
  select m.role
    from public.profiles p
    join public.business_members m on m.user_id = p.id and m.business_id = p.active_business_id
    join public.businesses b on b.id = m.business_id
    cross join lateral public.membership(b) s
   where p.id = auth.uid() and m.role <> 'pendiente' and s.state in ('prueba', 'activa', 'gracia')
$$;

-- Mesero, cajero y cocina quedan fuera a propósito: lo suyo se autoriza con member_role() en las tablas y RPC del restaurante.
create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.member_role() in ('dueno', 'vendedor'), false)
$$;

create or replace function public.is_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.member_role() = 'dueno', false)
$$;

-- ---------------------------------------------------------------------------
-- Equipo
-- ---------------------------------------------------------------------------
drop function public.set_member(uuid, public.app_role, text);
create function public.set_member(p_id uuid, p_role public.app_role, p_branch text) returns public.business_members
language plpgsql security definer set search_path = public as $$
declare v public.business_members; v_business uuid := public.current_business_id(); v_kind text;
begin
  perform public.assert_member();
  if not public.is_owner() then raise exception 'Solo el dueño puede administrar el equipo'; end if;
  if p_id = auth.uid() then raise exception 'No puedes cambiar tu propio rol'; end if;
  if p_role = 'dueno' then raise exception 'Solo puede haber un dueño'; end if;
  select kind into v_kind from public.businesses where id = v_business;
  if p_role <> 'pendiente' and p_role::text <> all (case v_kind when 'restaurante' then array['mesero', 'cajero', 'cocina'] else array['vendedor'] end) then
    raise exception 'Ese puesto no existe en este giro';
  end if;
  if p_branch is not null and not exists (select 1 from public.branches where id = p_branch and business_id = v_business) then
    raise exception 'Sucursal inválida';
  end if;
  update public.business_members set role = p_role, branch = p_branch
   where user_id = p_id and business_id = v_business returning * into v;
  if v.user_id is null then raise exception 'Colaborador no encontrado'; end if;
  return v;
end;
$$;

-- ---------------------------------------------------------------------------
-- Registro: sin código solo el perfil; con código, membresía pendiente en ese negocio
-- ---------------------------------------------------------------------------
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_name text := coalesce(nullif(trim(new.raw_user_meta_data ->> 'name'), ''), split_part(coalesce(new.email, ''), '@', 1));
  v_code text := nullif(upper(trim(new.raw_user_meta_data ->> 'invite_code')), '');
  v_business uuid;
begin
  if v_code is not null then
    select id into v_business from public.businesses where invite_code = v_code;
    if v_business is null then raise exception 'Código de invitación inválido'; end if;
  end if;
  insert into public.profiles (id, name, email, active_business_id) values (new.id, v_name, new.email, v_business);
  if v_business is not null then
    insert into public.business_members (user_id, business_id, role) values (new.id, v_business, 'pendiente');
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Pedidos: la sucursal del vendedor ahora sale de su membresía (resto igual a 20261101000100_create_order_seguro.sql)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_order(p jsonb)
 RETURNS orders
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v public.orders;
  v_business uuid := public.current_business_id();
  v_owner boolean := public.is_owner();
  it jsonb;
  cur int;
  br text := p ->> 'branch';
  v_customer text := nullif(p ->> 'customerId', '');
  v_subtotal numeric := 0;
  v_discount numeric := coalesce((p ->> 'discount')::numeric, 0);
  v_shipping numeric := coalesce((p ->> 'shipping')::numeric, 0);
  v_total numeric;
  v_payments jsonb;
  v_paid numeric;
  v_folio text;
  v_my_branch text;
  v_items jsonb;
  v_costs jsonb := '{}'::jsonb;
  v_seller text;
  v_status text;
  v_tier jsonb;
  v_price numeric;
  v_catalog numeric;
  v_min numeric;
  v_disc numeric;
begin
  perform public.assert_member();
  if jsonb_array_length(coalesce(p -> 'items', '[]'::jsonb)) = 0 then raise exception 'El pedido no tiene productos'; end if;
  if not exists (select 1 from public.branches where id = br and business_id = v_business) then raise exception 'Sucursal inválida'; end if;
  if v_customer is not null and not exists (select 1 from public.customers where id = v_customer and business_id = v_business) then
    raise exception 'Cliente inválido';
  end if;

  -- abs(x) >= 'Infinity' es verdadero para NaN e infinitos (NaN es mayor que todo en numeric)
  if abs(v_discount) >= 'Infinity'::numeric then raise exception 'Descuento inválido'; end if;
  if abs(v_shipping) >= 'Infinity'::numeric then raise exception 'Envío inválido'; end if;
  if exists (select 1 from jsonb_array_elements(coalesce(p -> 'payments', '[]'::jsonb)) x
              where abs((x ->> 'amount')::numeric) >= 'Infinity'::numeric) then
    raise exception 'Monto de pago inválido';
  end if;

  -- Los vendedores solo pueden vender en mostrador de su sucursal asignada
  if p ->> 'channel' = 'tienda' and not v_owner then
    select branch into v_my_branch from public.business_members where user_id = auth.uid() and business_id = v_business;
    if br is distinct from v_my_branch then
      raise exception 'Solo puedes vender en tu sucursal asignada';
    end if;
  end if;

  -- El nivel de mayoreo se lee de la configuración del negocio, nunca del payload
  if not v_owner and nullif(p ->> 'tierId', '') is not null then
    select t into v_tier
      from public.settings s, jsonb_array_elements(coalesce(s.value -> 'tiers', '[]'::jsonb)) t
     where s.business_id = v_business and s.key = 'wholesale' and t ->> 'id' = p ->> 'tierId';
    if v_tier is null then raise exception 'Nivel de mayoreo inválido'; end if;
    v_disc := coalesce((v_tier ->> 'discount')::numeric, 0);
  end if;

  select coalesce(jsonb_agg(x - 'unitCost' order by n), '[]'::jsonb) into v_items
    from jsonb_array_elements(p -> 'items') with ordinality t(x, n);

  -- Orden fijo de bloqueo para evitar interbloqueos entre ventas simultáneas
  for it in select value from jsonb_array_elements(p -> 'items') order by value ->> 'variantKey' loop
    if (it ->> 'qty')::int <= 0 then raise exception 'Cantidad inválida'; end if;
    v_price := coalesce((it ->> 'unitPrice')::numeric, -1);
    if v_price < 0 or abs(v_price) >= 'Infinity'::numeric then raise exception 'Precio inválido'; end if;
    if not v_owner then
      select pr.price into v_catalog
        from public.stock s join public.products pr on pr.id = s.product_id
       where s.variant_key = it ->> 'variantKey' and s.business_id = v_business
       limit 1;
      -- Mismo cálculo que tierPrice en src/lib/wholesale.ts. Si la variante no existe v_min es null y falla abajo por existencia.
      v_min := case when v_disc > 0 then round(v_catalog * (1 - v_disc) / 5) * 5 else v_catalog end;
      if v_price < v_min then raise exception 'Precio menor al de catálogo: solo el dueño puede cambiarlo'; end if;
    end if;
    select qty into cur from public.stock
     where variant_key = it ->> 'variantKey' and branch = br and business_id = v_business for update;
    if coalesce(cur, 0) < (it ->> 'qty')::int then
      raise exception 'Sin existencia suficiente: % % talla % (hay %)', it ->> 'name', it ->> 'color', it ->> 'size', coalesce(cur, 0);
    end if;
    update public.stock set qty = qty - (it ->> 'qty')::int
     where variant_key = it ->> 'variantKey' and branch = br and business_id = v_business;
    v_subtotal := v_subtotal + (it ->> 'qty')::int * v_price;
    v_costs := v_costs || jsonb_build_object(it ->> 'variantKey', coalesce(
      (select pc.cost from public.stock s join public.product_costs pc on pc.product_id = s.product_id
        where s.variant_key = it ->> 'variantKey' and s.branch = br and s.business_id = v_business), 0));
  end loop;

  if v_discount < 0 or v_discount > v_subtotal then raise exception 'Descuento inválido'; end if;
  if v_shipping < 0 then raise exception 'Envío inválido'; end if;
  v_total := v_subtotal - v_discount + v_shipping;
  select coalesce(jsonb_agg(x || jsonb_build_object('id', gen_random_uuid()::text, 'date', now())), '[]'::jsonb)
    into v_payments
  from jsonb_array_elements(coalesce(p -> 'payments', '[]'::jsonb)) x
  where (x ->> 'amount')::numeric > 0;
  select coalesce(sum((x ->> 'amount')::numeric), 0) into v_paid from jsonb_array_elements(v_payments) x;
  if v_paid > v_total then raise exception 'Los pagos exceden el total del pedido'; end if;

  select name into v_seller from public.profiles where id = auth.uid();
  v_status := case
    when v_paid >= v_total and p ->> 'channel' = 'tienda' and p ->> 'status' = 'entregado' then 'entregado'
    when v_paid >= v_total then 'pagado'
    when v_paid > 0 then 'apartado'
    else 'pendiente'
  end;

  -- Folio consecutivo del negocio
  update public.businesses set next_order_folio = next_order_folio + 1
   where id = v_business
  returning order_prefix || (next_order_folio - 1)::text into v_folio;

  insert into public.orders (business_id, folio, channel, customer_id, customer_name, branch, items, subtotal, discount, shipping, total,
                             payments, status, shipping_info, notes, pickup, quote_id, tier_id, seller)
  values (
    v_business, v_folio, p ->> 'channel', v_customer, p ->> 'customerName', br, v_items,
    v_subtotal, v_discount, v_shipping, v_total, v_payments,
    v_status,
    p -> 'shippingInfo', p ->> 'notes', coalesce((p ->> 'pickup')::boolean, false), p ->> 'quoteId', p ->> 'tierId', v_seller
  )
  returning * into v;

  insert into public.order_costs (order_id, business_id, costs) values (v.id, v_business, v_costs);

  insert into public.movements (business_id, type, product_id, variant_key, branch, qty, ref)
  select v_business, 'venta', s.product_id, s.variant_key, br, -(x ->> 'qty')::int, v_folio
  from jsonb_array_elements(p -> 'items') x
  join public.stock s on s.variant_key = x ->> 'variantKey' and s.branch = br and s.business_id = v_business;

  return v;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Plataforma: giro en la lista de negocios; el dueño sale de business_members
-- ---------------------------------------------------------------------------
drop function public.admin_businesses();
create function public.admin_businesses()
returns table (id uuid, name text, kind text, owner_name text, owner_email text, state text, ends_at timestamptz,
               trial_ends_at timestamptz, paid_until timestamptz, suspended_at timestamptz, suspended_reason text,
               members integer, orders_30d integer, created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.assert_platform_admin();
  return query
    select b.id, b.name, b.kind, o.name, o.email, m.state, m.ends_at, b.trial_ends_at, b.paid_until, b.suspended_at, b.suspended_reason,
           (select count(*)::int from public.business_members x where x.business_id = b.id and x.role <> 'pendiente'),
           (select count(*)::int from public.orders r where r.business_id = b.id and r.date > now() - interval '30 days'),
           b.created_at
      from public.businesses b
      cross join lateral public.membership(b) m
      left join public.business_members d on d.business_id = b.id and d.role = 'dueno'
      left join public.profiles o on o.id = d.user_id
     order by b.created_at desc;
end;
$$;

-- Ahora devuelve también el giro: {name, kind}, o null si el código no existe.
drop function public.invite_lookup(text, text);
create function public.invite_lookup(p_code text, p_key text) returns json
language plpgsql security definer set search_path = public as $$
begin
  -- Serializa por llave: sin esto, una ráfaga en paralelo cuenta antes de que se guarden sus intentos.
  perform pg_advisory_xact_lock(hashtext('invite_lookup:' || p_key));
  delete from public.invite_attempts where at < now() - interval '1 hour';
  if (select count(*) from public.invite_attempts where key = p_key and at > now() - interval '10 minutes') >= 30 then
    -- PT429: PostgREST responde 429 y la función lo reconoce por el código.
    raise exception 'Demasiados intentos, espera unos minutos' using errcode = 'PT429';
  end if;
  insert into public.invite_attempts (key) values (p_key);
  return (select json_build_object('name', name, 'kind', kind) from public.businesses where invite_code = upper(trim(p_code)));
end;
$$;

-- ---------------------------------------------------------------------------
-- Cuenta del dueño
-- ---------------------------------------------------------------------------
-- Crea un negocio en revisión del que quien llama es el dueño; devuelve su id. No lo activa: usa set_active_business().
-- p_tables todavía no se guarda: la tarea de restaurante lo usará para crear las mesas con QR.
create function public.create_business(p_name text, p_kind text, p_profile jsonb default '{}', p_tables int default 0) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_name text := trim(coalesce(p_name, ''));
begin
  if auth.uid() is null then raise exception 'No autorizado'; end if;
  if v_name = '' or length(v_name) > 80 then raise exception 'Nombre inválido'; end if;
  if p_kind is null or p_kind not in ('boutique', 'restaurante') then raise exception 'Giro inválido'; end if;
  if jsonb_typeof(coalesce(p_profile, '{}')) <> 'object' then raise exception 'Datos del negocio inválidos'; end if;
  if p_tables is null or p_tables < 0 or p_tables > 200 then raise exception 'Número de mesas inválido'; end if;
  -- Tope contra abuso: sin él, una sola cuenta podría llenar la base de negocios.
  if (select count(*) from public.business_members where user_id = auth.uid() and role = 'dueno') >= 10 then
    raise exception 'Llegaste al máximo de negocios por cuenta';
  end if;

  insert into public.businesses (name, kind) values (v_name, p_kind) returning id into v_id;
  perform public.seed_business_defaults(v_id);
  insert into public.business_members (user_id, business_id, role, branch)
  values (auth.uid(), v_id, 'dueno', (select id from public.branches where business_id = v_id and is_warehouse));

  -- Solo los datos de contacto y el color del formulario "Datos del negocio", cortos y como texto.
  update public.settings
     set value = value || (select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) from jsonb_each(p_profile) e (k, v)
                            where k in ('legalName', 'phone', 'email', 'instagram', 'web', 'city', 'address', 'accentColor')
                              and jsonb_typeof(v) = 'string' and length(v #>> '{}') <= 200)
   where business_id = v_id and key = 'profile';
  return v_id;
end;
$$;

create function public.set_active_business(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.business_members where user_id = auth.uid() and business_id = p_id) then
    raise exception 'Negocio no encontrado';
  end if;
  update public.profiles set active_business_id = p_id where id = auth.uid();
end;
$$;

-- Los negocios de quien llama (como dueño o como personal) para las cards de "Mis negocios".
-- Las ventas del mes (misma regla que owner_overview) solo se calculan donde es dueño.
-- shortcut: zona horaria fija de México; parametrizar si algún negocio opera en otra.
create function public.my_businesses() returns json
language sql stable security definer set search_path = public as $$
  select coalesce(json_agg(json_build_object(
      'id', b.id, 'name', b.name, 'kind', b.kind, 'role', m.role, 'state', s.state, 'endsAt', s.ends_at,
      'rejectionReason', case when s.state = 'rechazada' then b.suspended_reason end,
      'monthSales', case when m.role = 'dueno' then coalesce((
          select sum(o.total) from public.orders o
           where o.business_id = b.id and o.status in ('pagado', 'enviado', 'entregado')
             and o.date >= date_trunc('month', now() at time zone 'America/Mexico_City') at time zone 'America/Mexico_City'), 0) end,
      'active', b.id is not distinct from p.active_business_id, 'createdAt', b.created_at
    ) order by b.created_at), '[]'::json)
    from public.business_members m
    join public.businesses b on b.id = m.business_id
    join public.profiles p on p.id = m.user_id
    cross join lateral public.membership(b) s
   where m.user_id = auth.uid()
$$;

-- Estado de cobro de cada negocio del que quien llama es dueño, más los datos de pago (pantalla Membresías).
create function public.my_memberships() returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'priceMonthly', s.price_monthly, 'priceSetup', s.price_setup,
    'payment', json_build_object('bank', s.bank, 'clabe', s.clabe, 'holder', s.holder, 'whatsapp', s.whatsapp),
    'businesses', coalesce((
      select json_agg(json_build_object(
          'id', b.id, 'name', b.name, 'kind', b.kind, 'state', ms.state, 'endsAt', ms.ends_at,
          'trialEndsAt', b.trial_ends_at, 'paidUntil', b.paid_until, 'suspendedReason', b.suspended_reason,
          'lastPayment', (select json_build_object('at', e.at, 'amount', e.amount, 'note', e.note)
                            from public.membership_events e where e.business_id = b.id and e.action = 'pago'
                           order by e.at desc limit 1)
        ) order by b.created_at)
        from public.business_members m
        join public.businesses b on b.id = m.business_id
        cross join lateral public.membership(b) ms
       where m.user_id = auth.uid() and m.role = 'dueno'), '[]'::json))
    from public.platform_settings s
$$;

-- Agregados de los negocios activos de quien llama (solo donde es dueño) entre p_from (incluido) y p_to (excluido),
-- y del periodo anterior de la misma duración. Las ventas siguen las reglas de src/lib/metrics.ts (pagado, enviado y
-- entregado; utilidad = ingresos - costo - gastos - comisiones estimadas). Hoy solo suma pedidos de boutique.
-- shortcut: zona horaria fija de México para meses, mejor día y hora pico; parametrizar si algún negocio opera en otra.
create function public.owner_overview(p_from timestamptz, p_to timestamptz) returns json
language plpgsql stable security definer set search_path = public as $$
declare
  v_tz constant text := 'America/Mexico_City';
  v_prev timestamptz;
begin
  if auth.uid() is null then raise exception 'No autorizado'; end if;
  if p_from is null or p_to is null or p_to <= p_from then raise exception 'Rango inválido'; end if;
  v_prev := p_from - (p_to - p_from);
  return (
    with biz as (
      select b.id, b.name, b.kind
        from public.business_members m
        join public.businesses b on b.id = m.business_id
        cross join lateral public.membership(b) s
       where m.user_id = auth.uid() and m.role = 'dueno' and s.state in ('prueba', 'activa', 'gracia')
    ), sale as (
      select o.business_id, o.date as at, o.total, o.payments, o.date >= p_from as cur,
             coalesce((select sum((i ->> 'qty')::numeric * coalesce((c.costs ->> (i ->> 'variantKey'))::numeric, 0))
                         from jsonb_array_elements(o.items) i), 0) as cogs,
             coalesce((select sum((x ->> 'amount')::numeric * coalesce((st.value -> 'paymentFees' ->> (x ->> 'method'))::numeric, 0))
                         from jsonb_array_elements(o.payments) x), 0) as fees
        from public.orders o
        join biz on biz.id = o.business_id
        left join public.order_costs c on c.order_id = o.id
        left join public.settings st on st.business_id = o.business_id and st.key = 'sales'
       where o.status in ('pagado', 'enviado', 'entregado') and o.date >= v_prev and o.date < p_to
    ), spend as (
      select e.business_id, e.date as at, e.category, e.amount, e.date >= p_from as cur
        from public.expenses e
        join biz on biz.id = e.business_id
       where e.date >= v_prev and e.date < p_to
    ), per as (
      select biz.id, biz.name, biz.kind, w.cur,
             coalesce(s.revenue, 0) as revenue, coalesce(s.cogs, 0) as cogs, coalesce(s.fees, 0) as fees,
             coalesce(s.orders, 0) as orders, coalesce(e.expenses, 0) as expenses
        from biz
        cross join (values (true), (false)) w (cur)
        left join (select business_id, cur, sum(total) as revenue, sum(cogs) as cogs, sum(fees) as fees, count(*)::int as orders
                     from sale group by business_id, cur) s on s.business_id = biz.id and s.cur = w.cur
        left join (select business_id, cur, sum(amount) as expenses from spend group by business_id, cur) e
               on e.business_id = biz.id and e.cur = w.cur
    )
    select json_build_object(
      'from', p_from, 'to', p_to,
      'totals', (select json_build_object('revenue', coalesce(sum(revenue), 0), 'cogs', coalesce(sum(cogs), 0),
                        'expenses', coalesce(sum(expenses), 0), 'fees', coalesce(sum(fees), 0),
                        'profit', coalesce(sum(revenue - cogs - expenses - fees), 0), 'orders', coalesce(sum(orders), 0))
                   from per where cur),
      'previous', (select json_build_object('revenue', coalesce(sum(revenue), 0), 'cogs', coalesce(sum(cogs), 0),
                        'expenses', coalesce(sum(expenses), 0), 'fees', coalesce(sum(fees), 0),
                        'profit', coalesce(sum(revenue - cogs - expenses - fees), 0), 'orders', coalesce(sum(orders), 0))
                   from per where not cur),
      'businesses', coalesce((
        select json_agg(json_build_object('id', c.id, 'name', c.name, 'kind', c.kind, 'revenue', c.revenue, 'cogs', c.cogs,
                          'expenses', c.expenses, 'fees', c.fees, 'profit', c.revenue - c.cogs - c.expenses - c.fees,
                          'orders', c.orders, 'prevRevenue', pv.revenue,
                          'peakHour', (select json_build_object('dow', extract(dow from l)::int, 'hour', extract(hour from l)::int)
                                         from (select s.at at time zone v_tz as l from sale s where s.business_id = c.id and s.cur) t
                                        group by extract(dow from l), extract(hour from l)
                                        order by count(*) desc limit 1)
                        ) order by c.revenue desc)
          from per c join per pv on pv.id = c.id and not pv.cur where c.cur), '[]'::json),
      'byMonth', coalesce((
        select json_agg(json_build_object('businessId', business_id, 'month', mes, 'revenue', revenue, 'cogs', cogs, 'expenses', expenses)
                        order by mes, business_id)
          from (select business_id, mes, sum(revenue) as revenue, sum(cogs) as cogs, sum(expenses) as expenses
                  from (select business_id, (date_trunc('month', at at time zone v_tz))::date as mes, total as revenue, cogs, 0::numeric as expenses
                          from sale where cur
                        union all
                        select business_id, (date_trunc('month', at at time zone v_tz))::date, 0, 0, amount
                          from spend where cur) u
                 group by business_id, mes) g), '[]'::json),
      'paymentMethods', coalesce((
        select json_agg(json_build_object('businessId', business_id, 'method', method, 'amount', amount))
          from (select s.business_id, x ->> 'method' as method, sum((x ->> 'amount')::numeric) as amount
                  from sale s, jsonb_array_elements(s.payments) x where s.cur group by 1, 2) g), '[]'::json),
      'expenseCategories', coalesce((
        select json_agg(json_build_object('businessId', business_id, 'category', category, 'amount', amount))
          from (select business_id, category, sum(amount) as amount from spend where cur group by 1, 2) g), '[]'::json),
      'bestDay', (select json_build_object('day', d, 'revenue', r)
                    from (select (at at time zone v_tz)::date as d, sum(total) as r from sale where cur group by 1 order by 2 desc limit 1) t)
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Permisos de ejecución: nada para anon.
-- ---------------------------------------------------------------------------
revoke execute on function
  public.member_role(), public.set_member(uuid, public.app_role, text), public.admin_businesses(),
  public.create_business(text, text, jsonb, int), public.set_active_business(uuid), public.my_businesses(),
  public.my_memberships(), public.owner_overview(timestamptz, timestamptz), public.invite_lookup(text, text)
  from public, anon, authenticated;
grant execute on function
  public.member_role(), public.set_member(uuid, public.app_role, text), public.admin_businesses(),
  public.create_business(text, text, jsonb, int), public.set_active_business(uuid), public.my_businesses(),
  public.my_memberships(), public.owner_overview(timestamptz, timestamptz)
  to authenticated;
grant execute on function public.invite_lookup(text, text) to service_role;

-- ---------------------------------------------------------------------------
-- Perfil: solo la persona. Lectura propia, o de los miembros del negocio activo si quien llama es su dueño.
-- ---------------------------------------------------------------------------
drop policy "perfil propio o dueño" on public.profiles;
create policy "perfil propio o dueño del negocio" on public.profiles for select to authenticated using (
  id = auth.uid()
  or ((select public.is_owner()) and exists (
        select 1 from public.business_members m
         where m.user_id = profiles.id and m.business_id = (select public.current_business_id())))
);

create policy "membresía propia o dueño del negocio" on public.business_members for select to authenticated using (
  user_id = auth.uid()
  or (business_id = (select public.current_business_id()) and (select public.is_owner()))
);

alter table public.profiles drop column business_id, drop column role, drop column branch;

commit;


-- -----------------------------------------------------------------------------
-- 20261102000200_restaurante.sql
-- -----------------------------------------------------------------------------
begin;

-- Suite multi-negocio · restaurante: mesas con QR, menú con modificadores, pedidos de mesa y su lado público.
-- Requiere 20261102000101_multinegocio.sql (member_role(), business_members, businesses.kind).
-- · El personal (dueno, mesero, cajero, cocina) lee; solo el dueño edita menú, mesas y configuración.
-- · Los pedidos solo se escriben por RPC (security definer): el cliente nunca fija precios, estados ni tokens.
-- · El comensal anónimo solo entra por table_menu / table_order_status / table_order_transfer_notice (anon)
--   y por place_table_order (solo service_role, vía la Edge Function table-order).

-- Token aleatorio de 244 bits (dos uuid v4 sin guiones); sirve para el QR de la mesa y el seguimiento del pedido.
create function public.new_token() returns text
language sql volatile as $$ select replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '') $$;

create function public.is_restaurant_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.member_role() in ('dueno', 'mesero', 'cajero', 'cocina'), false)
$$;

-- Folio consecutivo de los pedidos de mesa (prefijo en settings.restaurant.folioPrefix).
alter table public.businesses add column next_table_folio integer not null default 1;

-- ---------------------------------------------------------------------------
-- Mesas
-- ---------------------------------------------------------------------------
create table public.dining_tables (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null default public.current_business_id() references public.businesses (id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 40),
  area text not null default '' check (length(area) <= 40),
  qr_token text not null unique default public.new_token(),
  active boolean not null default true,
  sort integer not null default 0,
  created_at timestamptz not null default now(),
  unique (id, business_id),
  unique (business_id, name)
);

-- ---------------------------------------------------------------------------
-- Menú
-- ---------------------------------------------------------------------------
-- modifiers = [{id, nombre, obligatorio, min, max, opciones:[{id, nombre, precio_extra, disponible}]}]
create function public.valid_modifiers(m jsonb) returns boolean
language plpgsql immutable as $$
declare g jsonb; o jsonb; gids text[] := '{}'; oids text[];
begin
  if jsonb_typeof(m) is distinct from 'array' or jsonb_array_length(m) > 20 then return false; end if;
  for g in select value from jsonb_array_elements(m) loop
    if jsonb_typeof(g) is distinct from 'object'
       or jsonb_typeof(g -> 'id') is distinct from 'string' or length(g ->> 'id') not between 1 and 40
       or jsonb_typeof(g -> 'nombre') is distinct from 'string' or length(g ->> 'nombre') not between 1 and 80
       or jsonb_typeof(g -> 'obligatorio') is distinct from 'boolean'
       or jsonb_typeof(g -> 'min') is distinct from 'number' or (g ->> 'min') !~ '^\d{1,3}$'
       or jsonb_typeof(g -> 'max') is distinct from 'number' or (g ->> 'max') !~ '^\d{1,3}$'
       or (g ->> 'max')::int < greatest((g ->> 'min')::int, 1)
       or jsonb_typeof(g -> 'opciones') is distinct from 'array' or jsonb_array_length(g -> 'opciones') > 50
       or g ->> 'id' = any (gids) then
      return false;
    end if;
    gids := gids || (g ->> 'id');
    oids := '{}';
    for o in select value from jsonb_array_elements(g -> 'opciones') loop
      if jsonb_typeof(o) is distinct from 'object'
         or jsonb_typeof(o -> 'id') is distinct from 'string' or length(o ->> 'id') not between 1 and 40
         or jsonb_typeof(o -> 'nombre') is distinct from 'string' or length(o ->> 'nombre') not between 1 and 80
         or jsonb_typeof(o -> 'precio_extra') is distinct from 'number' or (o ->> 'precio_extra') !~ '^\d{1,6}(\.\d{1,2})?$'
         or jsonb_typeof(o -> 'disponible') is distinct from 'boolean'
         or o ->> 'id' = any (oids) then
        return false;
      end if;
      oids := oids || (o ->> 'id');
    end loop;
  end loop;
  return true;
end;
$$;

create table public.menu_categories (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null default public.current_business_id() references public.businesses (id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 60),
  sort integer not null default 0,
  unique (id, business_id)
);

create table public.menu_items (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null default public.current_business_id() references public.businesses (id) on delete cascade,
  category_id uuid not null,
  name text not null check (length(trim(name)) between 1 and 80),
  description text not null default '' check (length(description) <= 300),
  price numeric(12, 2) not null check (price >= 0),
  photo text check (length(photo) <= 500),
  available boolean not null default true,
  sort integer not null default 0,
  modifiers jsonb not null default '[]' check (public.valid_modifiers(modifiers)),
  unique (id, business_id),
  foreign key (category_id, business_id) references public.menu_categories (id, business_id)
);
create index menu_items_business_idx on public.menu_items (business_id);

-- El costo del platillo solo lo ve el dueño (mismo patrón que product_costs).
create table public.menu_item_costs (
  item_id uuid primary key,
  business_id uuid not null default public.current_business_id() references public.businesses (id) on delete cascade,
  cost numeric(12, 2) not null default 0 check (cost >= 0),
  foreign key (item_id, business_id) references public.menu_items (id, business_id) on delete cascade
);

-- ---------------------------------------------------------------------------
-- Pedidos de mesa
-- ---------------------------------------------------------------------------
-- items = [{itemId, name, qty, basePrice, unitPrice, note, lineTotal, options:[{groupId, group, optionId, name, extra}]}]
-- Es una foto: no cambia si el dueño edita el menú después.
create table public.table_orders (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  table_id uuid not null,
  folio text not null,
  customer_name text not null check (length(customer_name) between 1 and 40),
  items jsonb not null,
  note text check (length(note) <= 300),
  total numeric(12, 2) not null check (total >= 0),
  payment_method text not null check (payment_method in ('efectivo', 'tarjeta', 'transferencia')),
  card_at_table boolean not null default false,
  status text not null default 'por_pagar'
    check (status in ('por_pagar', 'pagado', 'en_preparacion', 'terminado', 'entregado', 'cancelado')),
  tracking_token text not null unique default public.new_token(),
  transfer_notice_at timestamptz,
  created_at timestamptz not null default now(),
  paid_at timestamptz,
  preparing_at timestamptz,
  ready_at timestamptz,
  delivered_at timestamptz,
  cancelled_at timestamptz,
  unique (id, business_id),
  unique (business_id, folio),
  foreign key (table_id, business_id) references public.dining_tables (id, business_id)
);
create index table_orders_open_idx on public.table_orders (business_id, status, created_at);
create index table_orders_table_idx on public.table_orders (table_id);

-- Costo del pedido al momento de pedir; solo el dueño lo ve.
create table public.table_order_costs (
  order_id uuid primary key,
  business_id uuid not null references public.businesses (id) on delete cascade,
  cost numeric(12, 2) not null default 0,
  foreign key (order_id, business_id) references public.table_orders (id, business_id) on delete cascade
);

-- ---------------------------------------------------------------------------
-- RLS y permisos
-- ---------------------------------------------------------------------------
alter table public.dining_tables enable row level security;
alter table public.menu_categories enable row level security;
alter table public.menu_items enable row level security;
alter table public.menu_item_costs enable row level security;
alter table public.table_orders enable row level security;
alter table public.table_order_costs enable row level security;

revoke all on public.dining_tables, public.menu_categories, public.menu_items, public.menu_item_costs,
  public.table_orders, public.table_order_costs from anon, authenticated;
grant select on public.dining_tables, public.menu_categories, public.menu_items, public.table_orders to authenticated;
grant select, insert, update, delete on public.menu_categories, public.menu_items, public.menu_item_costs to authenticated;
-- qr_token no se escribe desde el cliente: nace aleatorio y solo regenerate_table_qr() lo cambia.
grant insert (business_id, name, area, active, sort), update (name, area, active, sort), delete on public.dining_tables to authenticated;
grant select on public.table_order_costs to authenticated;
grant execute on function public.new_token() to authenticated;

-- Todo el personal lee; solo el dueño escribe.
create policy "personal lee mesas" on public.dining_tables for select to authenticated
  using (business_id = (select public.current_business_id()) and (select public.is_restaurant_staff()));
create policy "dueño gestiona mesas" on public.dining_tables for all to authenticated
  using (business_id = (select public.current_business_id()) and (select public.is_owner()))
  with check (business_id = (select public.current_business_id()) and (select public.is_owner()));

create policy "personal lee categorías" on public.menu_categories for select to authenticated
  using (business_id = (select public.current_business_id()) and (select public.is_restaurant_staff()));
create policy "dueño gestiona categorías" on public.menu_categories for all to authenticated
  using (business_id = (select public.current_business_id()) and (select public.is_owner()))
  with check (business_id = (select public.current_business_id()) and (select public.is_owner()));

create policy "personal lee menú" on public.menu_items for select to authenticated
  using (business_id = (select public.current_business_id()) and (select public.is_restaurant_staff()));
create policy "dueño gestiona menú" on public.menu_items for all to authenticated
  using (business_id = (select public.current_business_id()) and (select public.is_owner()))
  with check (business_id = (select public.current_business_id()) and (select public.is_owner()));

create policy "dueño gestiona costos del menú" on public.menu_item_costs for all to authenticated
  using (business_id = (select public.current_business_id()) and (select public.is_owner()))
  with check (business_id = (select public.current_business_id()) and (select public.is_owner()));

create policy "personal lee pedidos de mesa" on public.table_orders for select to authenticated
  using (business_id = (select public.current_business_id()) and (select public.is_restaurant_staff()));
create policy "dueño lee costos de pedidos de mesa" on public.table_order_costs for select to authenticated
  using (business_id = (select public.current_business_id()) and (select public.is_owner()));

-- El personal del restaurante lee solo la configuración que su pantalla necesita (settings.is_member() los excluye).
create policy "personal del restaurante lee su configuración" on public.settings for select to authenticated
  using (business_id = (select public.current_business_id()) and key in ('restaurant', 'profile') and (select public.is_restaurant_staff()));

-- Pedidos en vivo para el personal (patrón postgres_changes).
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'table_orders') then
    alter publication supabase_realtime add table public.table_orders;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Configuración inicial y mesas al crear el negocio (misma firma que 20261102000101_multinegocio.sql)
-- ---------------------------------------------------------------------------
create or replace function public.create_business(p_name text, p_kind text, p_profile jsonb default '{}', p_tables int default 0) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_name text := trim(coalesce(p_name, ''));
begin
  if auth.uid() is null then raise exception 'No autorizado'; end if;
  if v_name = '' or length(v_name) > 80 then raise exception 'Nombre inválido'; end if;
  if p_kind is null or p_kind not in ('boutique', 'restaurante') then raise exception 'Giro inválido'; end if;
  if jsonb_typeof(coalesce(p_profile, '{}')) <> 'object' then raise exception 'Datos del negocio inválidos'; end if;
  if p_tables is null or p_tables < 0 or p_tables > 200 then raise exception 'Número de mesas inválido'; end if;
  -- Tope contra abuso: sin él, una sola cuenta podría llenar la base de negocios.
  if (select count(*) from public.business_members where user_id = auth.uid() and role = 'dueno') >= 10 then
    raise exception 'Llegaste al máximo de negocios por cuenta';
  end if;

  insert into public.businesses (name, kind) values (v_name, p_kind) returning id into v_id;
  perform public.seed_business_defaults(v_id);
  insert into public.business_members (user_id, business_id, role, branch)
  values (auth.uid(), v_id, 'dueno', (select id from public.branches where business_id = v_id and is_warehouse));

  -- Solo los datos de contacto y el color del formulario "Datos del negocio", cortos y como texto.
  update public.settings
     set value = value || (select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) from jsonb_each(p_profile) e (k, v)
                            where k in ('legalName', 'phone', 'email', 'instagram', 'web', 'city', 'address', 'accentColor')
                              and jsonb_typeof(v) = 'string' and length(v #>> '{}') <= 200)
   where business_id = v_id and key = 'profile';

  if p_kind = 'restaurante' then
    -- seed_business_defaults siembra datos de boutique: aquí sobran el catálogo de ropa, el mayoreo y los canales de envío.
    delete from public.settings where business_id = v_id and key in ('catalog', 'wholesale');
    update public.settings set value = jsonb_build_object('paymentFees', value -> 'paymentFees')
     where business_id = v_id and key = 'sales';
    insert into public.settings (business_id, key, value) values (v_id, 'restaurant', '{
      "cardAtTable": false,
      "methods": ["efectivo", "tarjeta"],
      "transfer": { "bank": "", "holder": "", "clabe": "" },
      "folioPrefix": "A"
    }'::jsonb);
    insert into public.dining_tables (business_id, name, sort)
    select v_id, 'Mesa ' || n, n from generate_series(1, p_tables) n;
  end if;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- RPC del personal
-- ---------------------------------------------------------------------------
-- "Regenerar QR": el QR impreso anterior deja de funcionar.
create function public.regenerate_table_qr(p_id uuid) returns public.dining_tables
language plpgsql security definer set search_path = public as $$
declare v public.dining_tables;
begin
  if not public.is_owner() then raise exception 'Solo el dueño puede regenerar el QR'; end if;
  update public.dining_tables set qr_token = public.new_token()
   where id = p_id and business_id = public.current_business_id() returning * into v;
  if v.id is null then raise exception 'Mesa no encontrada'; end if;
  return v;
end;
$$;

-- Único camino para cambiar el estado de un pedido. El dueño puede todo; cada puesto, solo lo suyo:
--   cajero: por_pagar→pagado y por_pagar→cancelado · mesero: por_pagar→pagado (solo tarjeta en la mesa con cardAtTable activo)
--   y terminado→entregado · cocina: pagado→en_preparacion→terminado.
create function public.set_table_order_status(p_id uuid, p_status text) returns public.table_orders
language plpgsql security definer set search_path = public as $$
declare v_role public.app_role := public.member_role(); o public.table_orders; v_ok boolean;
begin
  if v_role is null or v_role not in ('dueno', 'mesero', 'cajero', 'cocina') then raise exception 'No autorizado'; end if;
  select * into o from public.table_orders where id = p_id and business_id = public.current_business_id() for update;
  if o.id is null then raise exception 'Pedido no encontrado'; end if;
  if (o.status, p_status) not in (('por_pagar', 'pagado'), ('pagado', 'en_preparacion'), ('en_preparacion', 'terminado'),
                                  ('terminado', 'entregado'), ('por_pagar', 'cancelado')) then
    raise exception 'Ese cambio de estado no está permitido';
  end if;
  v_ok := v_role = 'dueno' or case p_status
    when 'pagado' then v_role = 'cajero' or (v_role = 'mesero' and o.card_at_table and coalesce(
      (select (value ->> 'cardAtTable')::boolean from public.settings where business_id = o.business_id and key = 'restaurant'), false))
    when 'en_preparacion' then v_role = 'cocina'
    when 'terminado' then v_role = 'cocina'
    when 'entregado' then v_role = 'mesero'
    when 'cancelado' then v_role = 'cajero'
  end;
  if not coalesce(v_ok, false) then raise exception 'Tu puesto no puede hacer este cambio'; end if;
  update public.table_orders set status = p_status,
    paid_at = case when p_status = 'pagado' then now() else paid_at end,
    preparing_at = case when p_status = 'en_preparacion' then now() else preparing_at end,
    ready_at = case when p_status = 'terminado' then now() else ready_at end,
    delivered_at = case when p_status = 'entregado' then now() else delivered_at end,
    cancelled_at = case when p_status = 'cancelado' then now() else cancelled_at end
   where id = o.id returning * into o;
  return o;
end;
$$;

-- ---------------------------------------------------------------------------
-- Lado público (comensal anónimo)
-- ---------------------------------------------------------------------------
-- Menú de la mesa del QR; null si el token no existe, la mesa está inactiva o el restaurante no opera.
create function public.table_menu(p_token text) returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'business', json_build_object('name', b.name, 'logoUrl', pr.value ->> 'logoUrl', 'accentColor', pr.value ->> 'accentColor'),
    'table', json_build_object('name', t.name, 'area', t.area),
    'cardAtTable', coalesce((cf.value ->> 'cardAtTable')::boolean, false),
    'methods', coalesce(cf.value -> 'methods', '["efectivo"]'::jsonb),
    'categories', coalesce((
      select json_agg(json_build_object('id', c.id, 'name', c.name, 'items', coalesce((
          select json_agg(json_build_object('id', i.id, 'name', i.name, 'description', i.description, 'price', i.price,
                                            'photo', i.photo, 'modifiers', i.modifiers) order by i.sort, i.name)
            from public.menu_items i where i.category_id = c.id and i.available), '[]'::json)) order by c.sort, c.name)
        from public.menu_categories c where c.business_id = b.id), '[]'::json))
    from public.dining_tables t
    join public.businesses b on b.id = t.business_id
    cross join lateral public.membership(b) m
    left join public.settings cf on cf.business_id = b.id and cf.key = 'restaurant'
    left join public.settings pr on pr.business_id = b.id and pr.key = 'profile'
   where t.qr_token = p_token and t.active and b.kind = 'restaurante' and m.state in ('prueba', 'activa', 'gracia')
$$;

-- Estado de un solo pedido, por su token de seguimiento; null si no existe. Los datos de transferencia solo salen
-- si el pedido es por transferencia.
create function public.table_order_status(p_tracking text) returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'folio', o.folio, 'status', o.status, 'customerName', o.customer_name, 'items', o.items, 'note', o.note,
    'total', o.total, 'paymentMethod', o.payment_method, 'cardAtTable', o.card_at_table,
    'transferNotified', o.transfer_notice_at is not null, 'table', t.name, 'business', b.name,
    'transfer', case when o.payment_method = 'transferencia' then cf.value -> 'transfer' end,
    'createdAt', o.created_at, 'paidAt', o.paid_at, 'preparingAt', o.preparing_at, 'readyAt', o.ready_at,
    'deliveredAt', o.delivered_at, 'cancelledAt', o.cancelled_at)
    from public.table_orders o
    join public.dining_tables t on t.id = o.table_id
    join public.businesses b on b.id = o.business_id
    left join public.settings cf on cf.business_id = b.id and cf.key = 'restaurant'
   where o.tracking_token = p_tracking
$$;

-- "Ya transferí": marca el pedido para que caja lo revise. No hay comprobante: caja lo confirma en el banco.
-- Es idempotente y exige el token de seguimiento, que no se puede adivinar.
create function public.table_order_transfer_notice(p_tracking text) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.table_orders set transfer_notice_at = coalesce(transfer_notice_at, now())
   where tracking_token = p_tracking and status = 'por_pagar' and payment_method = 'transferencia';
  if not found then raise exception 'Pedido no disponible'; end if;
end;
$$;

-- Crea el pedido recalculando todo en el servidor (precios, modificadores, total). Solo service_role (Edge Function
-- table-order); p_key es la IP que pone la función. Los errores de validación llevan errcode PT422 (HTTP 422) y el
-- límite PT429. shortcut: el límite por IP cuenta solo pedidos creados (un rechazo revierte su intento); suficiente
-- porque el rechazo no escribe nada. Las IP compartidas (Wi-Fi del local) comparten el tope de 30 pedidos / 10 min.
create function public.place_table_order(p_token text, p_name text, p_items jsonb, p_note text, p_method text, p_key text)
returns json
language plpgsql volatile security definer set search_path = public as $$
declare
  c_open constant int := 8;  -- pedidos abiertos por mesa
  v_tbl public.dining_tables; v_cfg jsonb;
  v_name text := trim(coalesce(p_name, '')); v_note text := nullif(trim(coalesce(p_note, '')), '');
  it jsonb; v_menu public.menu_items; g jsonb; s jsonb; opt jsonb; v_sel jsonb; v_opts jsonb;
  v_lines jsonb := '[]'; v_qty int; v_unit numeric; v_total numeric := 0; v_cost numeric := 0;
  v_n int; v_min int; v_inote text; v_folio text; v_card boolean; v_order public.table_orders;
begin
  perform pg_advisory_xact_lock(hashtext('place_table_order:' || p_key));
  delete from public.invite_attempts where at < now() - interval '1 hour';
  if (select count(*) from public.invite_attempts where key = p_key and at > now() - interval '10 minutes') >= 30 then
    raise exception 'Demasiados intentos, espera unos minutos' using errcode = 'PT429';
  end if;

  select * into v_tbl from public.dining_tables where qr_token = p_token for update;
  if v_tbl.id is null or not v_tbl.active then raise exception 'Mesa no disponible' using errcode = 'PT422'; end if;
  if not exists (select 1 from public.businesses b cross join lateral public.membership(b) m
                  where b.id = v_tbl.business_id and b.kind = 'restaurante' and m.state in ('prueba', 'activa', 'gracia')) then
    raise exception 'Restaurante no disponible' using errcode = 'PT422';
  end if;
  select value into v_cfg from public.settings where business_id = v_tbl.business_id and key = 'restaurant';
  v_cfg := coalesce(v_cfg, '{}');

  if length(v_name) not between 1 and 40 then raise exception 'Escribe tu nombre (máximo 40 letras)' using errcode = 'PT422'; end if;
  if length(v_note) > 300 then raise exception 'La nota es muy larga' using errcode = 'PT422'; end if;
  if p_method is null or p_method not in ('efectivo', 'tarjeta', 'transferencia')
     or not (coalesce(v_cfg -> 'methods', '["efectivo"]'::jsonb) ? p_method) then
    raise exception 'Método de pago no disponible' using errcode = 'PT422';
  end if;
  v_card := p_method = 'tarjeta' and coalesce((v_cfg ->> 'cardAtTable')::boolean, false);
  if (select count(*) from public.table_orders
       where table_id = v_tbl.id and status in ('por_pagar', 'pagado', 'en_preparacion', 'terminado')) >= c_open then
    raise exception 'Esta mesa tiene muchos pedidos abiertos, avisa al personal' using errcode = 'PT422';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 30 then
    raise exception 'El pedido no tiene productos' using errcode = 'PT422';
  end if;

  for it in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(it) is distinct from 'object' or (it ->> 'qty') !~ '^\d{1,2}$' or (it ->> 'qty')::int not between 1 and 20 then
      raise exception 'Cantidad inválida' using errcode = 'PT422';
    end if;
    v_qty := (it ->> 'qty')::int;
    v_inote := nullif(trim(coalesce(it ->> 'note', '')), '');
    if length(v_inote) > 140 then raise exception 'La nota del producto es muy larga' using errcode = 'PT422'; end if;
    select * into v_menu from public.menu_items
     where id::text = it ->> 'itemId' and business_id = v_tbl.business_id and available;
    if v_menu.id is null then raise exception 'Un producto ya no está disponible' using errcode = 'PT422'; end if;

    v_sel := coalesce(it -> 'options', '[]'::jsonb);
    if jsonb_typeof(v_sel) is distinct from 'array' or jsonb_array_length(v_sel) > 30 then
      raise exception 'Opciones inválidas' using errcode = 'PT422';
    end if;
    -- Una selección que apunta a un grupo que el producto no tiene no se ignora: se rechaza.
    if exists (select 1 from jsonb_array_elements(v_sel) x
                where not exists (select 1 from jsonb_array_elements(v_menu.modifiers) m where m ->> 'id' = x ->> 'groupId')) then
      raise exception 'Opciones inválidas' using errcode = 'PT422';
    end if;

    v_unit := v_menu.price; v_opts := '[]';
    for g in select value from jsonb_array_elements(v_menu.modifiers) loop
      v_n := (select count(*) from jsonb_array_elements(v_sel) x where x ->> 'groupId' = g ->> 'id');
      v_min := greatest((g ->> 'min')::int, case when (g ->> 'obligatorio')::boolean then 1 else 0 end);
      if v_n < v_min or v_n > (g ->> 'max')::int then
        raise exception 'Elige entre % y % opciones en "%" de "%"', v_min, g ->> 'max', g ->> 'nombre', v_menu.name using errcode = 'PT422';
      end if;
      if (select count(distinct x ->> 'optionId') from jsonb_array_elements(v_sel) x where x ->> 'groupId' = g ->> 'id') <> v_n then
        raise exception 'Opción repetida en "%"', g ->> 'nombre' using errcode = 'PT422';
      end if;
      for s in select value from jsonb_array_elements(v_sel) x where x ->> 'groupId' = g ->> 'id' loop
        select value into opt from jsonb_array_elements(g -> 'opciones')
         where value ->> 'id' = s ->> 'optionId' and (value ->> 'disponible')::boolean;
        if opt is null then raise exception 'Una opción de "%" ya no está disponible', g ->> 'nombre' using errcode = 'PT422'; end if;
        v_unit := v_unit + (opt ->> 'precio_extra')::numeric;
        v_opts := v_opts || jsonb_build_array(jsonb_build_object('groupId', g ->> 'id', 'group', g ->> 'nombre',
          'optionId', opt ->> 'id', 'name', opt ->> 'nombre', 'extra', (opt ->> 'precio_extra')::numeric));
      end loop;
    end loop;

    v_lines := v_lines || jsonb_build_array(jsonb_build_object('itemId', v_menu.id, 'name', v_menu.name, 'qty', v_qty,
      'basePrice', v_menu.price, 'unitPrice', v_unit, 'note', v_inote, 'lineTotal', v_unit * v_qty, 'options', v_opts));
    v_total := v_total + v_unit * v_qty;
    v_cost := v_cost + v_qty * coalesce((select cost from public.menu_item_costs where item_id = v_menu.id), 0);
  end loop;

  update public.businesses set next_table_folio = next_table_folio + 1 where id = v_tbl.business_id
  returning coalesce(nullif(left(v_cfg ->> 'folioPrefix', 4), ''), 'A') || '-' || (next_table_folio - 1) into v_folio;

  insert into public.table_orders (business_id, table_id, folio, customer_name, items, note, total, payment_method, card_at_table)
  values (v_tbl.business_id, v_tbl.id, v_folio, v_name, v_lines, v_note, v_total, p_method, v_card)
  returning * into v_order;
  insert into public.table_order_costs (order_id, business_id, cost) values (v_order.id, v_order.business_id, v_cost);
  insert into public.invite_attempts (key) values (p_key);

  return json_build_object('trackingToken', v_order.tracking_token, 'folio', v_order.folio, 'status', v_order.status,
                           'total', v_order.total, 'paymentMethod', v_order.payment_method, 'cardAtTable', v_order.card_at_table);
end;
$$;

-- ---------------------------------------------------------------------------
-- Ventas del restaurante en las vistas del dueño (versión de 20261102000101_multinegocio.sql)
-- ---------------------------------------------------------------------------

-- Los negocios de quien llama (como dueño o como personal) para las cards de "Mis negocios".
-- Las ventas del mes (misma regla que owner_overview) solo se calculan donde es dueño.
-- shortcut: zona horaria fija de México; parametrizar si algún negocio opera en otra.
create or replace function public.my_businesses() returns json
language sql stable security definer set search_path = public as $$
  select coalesce(json_agg(json_build_object(
      'id', b.id, 'name', b.name, 'kind', b.kind, 'role', m.role, 'state', s.state, 'endsAt', s.ends_at,
      'rejectionReason', case when s.state = 'rechazada' then b.suspended_reason end,
      'monthSales', case when m.role = 'dueno' then coalesce((
          select sum(o.total) from public.orders o
           where o.business_id = b.id and o.status in ('pagado', 'enviado', 'entregado')
             and o.date >= date_trunc('month', now() at time zone 'America/Mexico_City') at time zone 'America/Mexico_City'), 0)
        + coalesce((
          select sum(t.total) from public.table_orders t
           where t.business_id = b.id and t.paid_at >= date_trunc('month', now() at time zone 'America/Mexico_City') at time zone 'America/Mexico_City'), 0) end,
      'active', b.id is not distinct from p.active_business_id, 'createdAt', b.created_at
    ) order by b.created_at), '[]'::json)
    from public.business_members m
    join public.businesses b on b.id = m.business_id
    join public.profiles p on p.id = m.user_id
    cross join lateral public.membership(b) s
   where m.user_id = auth.uid()
$$;

-- Agregados de los negocios activos de quien llama (solo donde es dueño) entre p_from (incluido) y p_to (excluido),
-- y del periodo anterior de la misma duración. Las ventas siguen las reglas de src/lib/metrics.ts (pagado, enviado y
-- entregado; utilidad = ingresos - costo - gastos - comisiones estimadas). Suma también los pedidos de mesa del restaurante desde que se confirma su pago.
-- shortcut: zona horaria fija de México para meses, mejor día y hora pico; parametrizar si algún negocio opera en otra.
create or replace function public.owner_overview(p_from timestamptz, p_to timestamptz) returns json
language plpgsql stable security definer set search_path = public as $$
declare
  v_tz constant text := 'America/Mexico_City';
  v_prev timestamptz;
begin
  if auth.uid() is null then raise exception 'No autorizado'; end if;
  if p_from is null or p_to is null or p_to <= p_from then raise exception 'Rango inválido'; end if;
  v_prev := p_from - (p_to - p_from);
  return (
    with biz as (
      select b.id, b.name, b.kind
        from public.business_members m
        join public.businesses b on b.id = m.business_id
        cross join lateral public.membership(b) s
       where m.user_id = auth.uid() and m.role = 'dueno' and s.state in ('prueba', 'activa', 'gracia')
    ), sale as (
      select o.business_id, o.date as at, o.total, o.payments, o.date >= p_from as cur,
             coalesce((select sum((i ->> 'qty')::numeric * coalesce((c.costs ->> (i ->> 'variantKey'))::numeric, 0))
                         from jsonb_array_elements(o.items) i), 0) as cogs,
             coalesce((select sum((x ->> 'amount')::numeric * coalesce((st.value -> 'paymentFees' ->> (x ->> 'method'))::numeric, 0))
                         from jsonb_array_elements(o.payments) x), 0) as fees
        from public.orders o
        join biz on biz.id = o.business_id
        left join public.order_costs c on c.order_id = o.id
        left join public.settings st on st.business_id = o.business_id and st.key = 'sales'
       where o.status in ('pagado', 'enviado', 'entregado') and o.date >= v_prev and o.date < p_to
      union all
      -- Restaurante: el cobro cuenta desde que se confirma el pago (paid_at); cancelados nunca lo tienen.
      select t.business_id, t.paid_at, t.total, jsonb_build_array(jsonb_build_object('method', t.payment_method, 'amount', t.total)),
             t.paid_at >= p_from, coalesce(c.cost, 0),
             t.total * coalesce((st.value -> 'paymentFees' ->> t.payment_method)::numeric, 0)
        from public.table_orders t
        join biz on biz.id = t.business_id
        left join public.table_order_costs c on c.order_id = t.id
        left join public.settings st on st.business_id = t.business_id and st.key = 'sales'
       where t.paid_at >= v_prev and t.paid_at < p_to
    ), spend as (
      select e.business_id, e.date as at, e.category, e.amount, e.date >= p_from as cur
        from public.expenses e
        join biz on biz.id = e.business_id
       where e.date >= v_prev and e.date < p_to
    ), per as (
      select biz.id, biz.name, biz.kind, w.cur,
             coalesce(s.revenue, 0) as revenue, coalesce(s.cogs, 0) as cogs, coalesce(s.fees, 0) as fees,
             coalesce(s.orders, 0) as orders, coalesce(e.expenses, 0) as expenses
        from biz
        cross join (values (true), (false)) w (cur)
        left join (select business_id, cur, sum(total) as revenue, sum(cogs) as cogs, sum(fees) as fees, count(*)::int as orders
                     from sale group by business_id, cur) s on s.business_id = biz.id and s.cur = w.cur
        left join (select business_id, cur, sum(amount) as expenses from spend group by business_id, cur) e
               on e.business_id = biz.id and e.cur = w.cur
    )
    select json_build_object(
      'from', p_from, 'to', p_to,
      'totals', (select json_build_object('revenue', coalesce(sum(revenue), 0), 'cogs', coalesce(sum(cogs), 0),
                        'expenses', coalesce(sum(expenses), 0), 'fees', coalesce(sum(fees), 0),
                        'profit', coalesce(sum(revenue - cogs - expenses - fees), 0), 'orders', coalesce(sum(orders), 0))
                   from per where cur),
      'previous', (select json_build_object('revenue', coalesce(sum(revenue), 0), 'cogs', coalesce(sum(cogs), 0),
                        'expenses', coalesce(sum(expenses), 0), 'fees', coalesce(sum(fees), 0),
                        'profit', coalesce(sum(revenue - cogs - expenses - fees), 0), 'orders', coalesce(sum(orders), 0))
                   from per where not cur),
      'businesses', coalesce((
        select json_agg(json_build_object('id', c.id, 'name', c.name, 'kind', c.kind, 'revenue', c.revenue, 'cogs', c.cogs,
                          'expenses', c.expenses, 'fees', c.fees, 'profit', c.revenue - c.cogs - c.expenses - c.fees,
                          'orders', c.orders, 'prevRevenue', pv.revenue,
                          'peakHour', (select json_build_object('dow', extract(dow from l)::int, 'hour', extract(hour from l)::int)
                                         from (select s.at at time zone v_tz as l from sale s where s.business_id = c.id and s.cur) t
                                        group by extract(dow from l), extract(hour from l)
                                        order by count(*) desc limit 1)
                        ) order by c.revenue desc)
          from per c join per pv on pv.id = c.id and not pv.cur where c.cur), '[]'::json),
      'byMonth', coalesce((
        select json_agg(json_build_object('businessId', business_id, 'month', mes, 'revenue', revenue, 'cogs', cogs, 'expenses', expenses)
                        order by mes, business_id)
          from (select business_id, mes, sum(revenue) as revenue, sum(cogs) as cogs, sum(expenses) as expenses
                  from (select business_id, (date_trunc('month', at at time zone v_tz))::date as mes, total as revenue, cogs, 0::numeric as expenses
                          from sale where cur
                        union all
                        select business_id, (date_trunc('month', at at time zone v_tz))::date, 0, 0, amount
                          from spend where cur) u
                 group by business_id, mes) g), '[]'::json),
      'paymentMethods', coalesce((
        select json_agg(json_build_object('businessId', business_id, 'method', method, 'amount', amount))
          from (select s.business_id, x ->> 'method' as method, sum((x ->> 'amount')::numeric) as amount
                  from sale s, jsonb_array_elements(s.payments) x where s.cur group by 1, 2) g), '[]'::json),
      'expenseCategories', coalesce((
        select json_agg(json_build_object('businessId', business_id, 'category', category, 'amount', amount))
          from (select business_id, category, sum(amount) as amount from spend where cur group by 1, 2) g), '[]'::json),
      'bestDay', (select json_build_object('day', d, 'revenue', r)
                    from (select (at at time zone v_tz)::date as d, sum(total) as r from sale where cur group by 1 order by 2 desc limit 1) t)
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Permisos de ejecución
-- ---------------------------------------------------------------------------
revoke execute on function
  public.is_restaurant_staff(), public.regenerate_table_qr(uuid), public.set_table_order_status(uuid, text),
  public.table_menu(text), public.table_order_status(text), public.table_order_transfer_notice(text),
  public.place_table_order(text, text, jsonb, text, text, text)
  from public, anon, authenticated;
grant execute on function public.is_restaurant_staff(), public.regenerate_table_qr(uuid), public.set_table_order_status(uuid, text)
  to authenticated;
grant execute on function public.table_menu(text), public.table_order_status(text), public.table_order_transfer_notice(text)
  to anon, authenticated;
grant execute on function public.place_table_order(text, text, jsonb, text, text, text) to service_role;

commit;


-- -----------------------------------------------------------------------------
-- 20261102000300_menu_mensaje.sql
-- -----------------------------------------------------------------------------
begin;

-- Mensaje de bienvenida del menú público: settings.restaurant.welcome (hasta 200 caracteres) sale en table_menu.business.welcome.
-- Solo cambia el cuerpo de table_menu; firma y permisos (anon) se conservan.
create or replace function public.table_menu(p_token text) returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'business', json_build_object('name', b.name, 'logoUrl', pr.value ->> 'logoUrl', 'accentColor', pr.value ->> 'accentColor',
                                  'welcome', nullif(left(cf.value ->> 'welcome', 200), '')),
    'table', json_build_object('name', t.name, 'area', t.area),
    'cardAtTable', coalesce((cf.value ->> 'cardAtTable')::boolean, false),
    'methods', coalesce(cf.value -> 'methods', '["efectivo"]'::jsonb),
    'categories', coalesce((
      select json_agg(json_build_object('id', c.id, 'name', c.name, 'items', coalesce((
          select json_agg(json_build_object('id', i.id, 'name', i.name, 'description', i.description, 'price', i.price,
                                            'photo', i.photo, 'modifiers', i.modifiers) order by i.sort, i.name)
            from public.menu_items i where i.category_id = c.id and i.available), '[]'::json)) order by c.sort, c.name)
        from public.menu_categories c where c.business_id = b.id), '[]'::json))
    from public.dining_tables t
    join public.businesses b on b.id = t.business_id
    cross join lateral public.membership(b) m
    left join public.settings cf on cf.business_id = b.id and cf.key = 'restaurant'
    left join public.settings pr on pr.business_id = b.id and pr.key = 'profile'
   where t.qr_token = p_token and t.active and b.kind = 'restaurante' and m.state in ('prueba', 'activa', 'gracia')
$$;

commit;


-- -----------------------------------------------------------------------------
-- 20261102000400_owner_top_items.sql
-- -----------------------------------------------------------------------------
begin;

-- owner_overview: agrega topItems (los 3 platillos/productos más vendidos por negocio, por piezas) y separa en paymentMethods
-- la tarjeta del restaurante cobrada en la mesa o en caja (campo atTable; null en boutique y en otros métodos).
-- Solo cambia el cuerpo: firma, permisos y la regla (solo negocios propios, como dueño, con cobro al corriente) se conservan.
create or replace function public.owner_overview(p_from timestamptz, p_to timestamptz) returns json
language plpgsql stable security definer set search_path = public as $$
declare
  v_tz constant text := 'America/Mexico_City';
  v_prev timestamptz;
begin
  if auth.uid() is null then raise exception 'No autorizado'; end if;
  if p_from is null or p_to is null or p_to <= p_from then raise exception 'Rango inválido'; end if;
  v_prev := p_from - (p_to - p_from);
  return (
    with biz as (
      select b.id, b.name, b.kind
        from public.business_members m
        join public.businesses b on b.id = m.business_id
        cross join lateral public.membership(b) s
       where m.user_id = auth.uid() and m.role = 'dueno' and s.state in ('prueba', 'activa', 'gracia')
    ), sale as (
      select o.business_id, o.date as at, o.total, o.payments, o.date >= p_from as cur, o.items,
             coalesce((select sum((i ->> 'qty')::numeric * coalesce((c.costs ->> (i ->> 'variantKey'))::numeric, 0))
                         from jsonb_array_elements(o.items) i), 0) as cogs,
             coalesce((select sum((x ->> 'amount')::numeric * coalesce((st.value -> 'paymentFees' ->> (x ->> 'method'))::numeric, 0))
                         from jsonb_array_elements(o.payments) x), 0) as fees
        from public.orders o
        join biz on biz.id = o.business_id
        left join public.order_costs c on c.order_id = o.id
        left join public.settings st on st.business_id = o.business_id and st.key = 'sales'
       where o.status in ('pagado', 'enviado', 'entregado') and o.date >= v_prev and o.date < p_to
      union all
      -- Restaurante: el cobro cuenta desde que se confirma el pago (paid_at); cancelados nunca lo tienen.
      select t.business_id, t.paid_at, t.total, jsonb_build_array(jsonb_build_object('method', t.payment_method, 'amount', t.total, 'atTable', t.card_at_table)),
             t.paid_at >= p_from, t.items, coalesce(c.cost, 0),
             t.total * coalesce((st.value -> 'paymentFees' ->> t.payment_method)::numeric, 0)
        from public.table_orders t
        join biz on biz.id = t.business_id
        left join public.table_order_costs c on c.order_id = t.id
        left join public.settings st on st.business_id = t.business_id and st.key = 'sales'
       where t.paid_at >= v_prev and t.paid_at < p_to
    ), spend as (
      select e.business_id, e.date as at, e.category, e.amount, e.date >= p_from as cur
        from public.expenses e
        join biz on biz.id = e.business_id
       where e.date >= v_prev and e.date < p_to
    ), per as (
      select biz.id, biz.name, biz.kind, w.cur,
             coalesce(s.revenue, 0) as revenue, coalesce(s.cogs, 0) as cogs, coalesce(s.fees, 0) as fees,
             coalesce(s.orders, 0) as orders, coalesce(e.expenses, 0) as expenses
        from biz
        cross join (values (true), (false)) w (cur)
        left join (select business_id, cur, sum(total) as revenue, sum(cogs) as cogs, sum(fees) as fees, count(*)::int as orders
                     from sale group by business_id, cur) s on s.business_id = biz.id and s.cur = w.cur
        left join (select business_id, cur, sum(amount) as expenses from spend group by business_id, cur) e
               on e.business_id = biz.id and e.cur = w.cur
    )
    select json_build_object(
      'from', p_from, 'to', p_to,
      'totals', (select json_build_object('revenue', coalesce(sum(revenue), 0), 'cogs', coalesce(sum(cogs), 0),
                        'expenses', coalesce(sum(expenses), 0), 'fees', coalesce(sum(fees), 0),
                        'profit', coalesce(sum(revenue - cogs - expenses - fees), 0), 'orders', coalesce(sum(orders), 0))
                   from per where cur),
      'previous', (select json_build_object('revenue', coalesce(sum(revenue), 0), 'cogs', coalesce(sum(cogs), 0),
                        'expenses', coalesce(sum(expenses), 0), 'fees', coalesce(sum(fees), 0),
                        'profit', coalesce(sum(revenue - cogs - expenses - fees), 0), 'orders', coalesce(sum(orders), 0))
                   from per where not cur),
      'businesses', coalesce((
        select json_agg(json_build_object('id', c.id, 'name', c.name, 'kind', c.kind, 'revenue', c.revenue, 'cogs', c.cogs,
                          'expenses', c.expenses, 'fees', c.fees, 'profit', c.revenue - c.cogs - c.expenses - c.fees,
                          'orders', c.orders, 'prevRevenue', pv.revenue,
                          'peakHour', (select json_build_object('dow', extract(dow from l)::int, 'hour', extract(hour from l)::int)
                                         from (select s.at at time zone v_tz as l from sale s where s.business_id = c.id and s.cur) t
                                        group by extract(dow from l), extract(hour from l)
                                        order by count(*) desc limit 1)
                        ) order by c.revenue desc)
          from per c join per pv on pv.id = c.id and not pv.cur where c.cur), '[]'::json),
      'byMonth', coalesce((
        select json_agg(json_build_object('businessId', business_id, 'month', mes, 'revenue', revenue, 'cogs', cogs, 'expenses', expenses)
                        order by mes, business_id)
          from (select business_id, mes, sum(revenue) as revenue, sum(cogs) as cogs, sum(expenses) as expenses
                  from (select business_id, (date_trunc('month', at at time zone v_tz))::date as mes, total as revenue, cogs, 0::numeric as expenses
                          from sale where cur
                        union all
                        select business_id, (date_trunc('month', at at time zone v_tz))::date, 0, 0, amount
                          from spend where cur) u
                 group by business_id, mes) g), '[]'::json),
      'paymentMethods', coalesce((
        select json_agg(json_build_object('businessId', business_id, 'method', method, 'atTable', at_table, 'amount', amount))
          from (select s.business_id, x ->> 'method' as method, (x ->> 'atTable')::boolean as at_table, sum((x ->> 'amount')::numeric) as amount
                  from sale s, jsonb_array_elements(s.payments) x where s.cur group by 1, 2, 3) g), '[]'::json),
      'topItems', coalesce((
        select json_agg(json_build_object('businessId', business_id, 'name', name, 'qty', qty) order by business_id, qty desc, name)
          from (select business_id, name, qty, row_number() over (partition by business_id order by qty desc, name) as rn
                  from (select s.business_id, max(i ->> 'name') as name, sum((i ->> 'qty')::numeric) as qty
                          from sale s, jsonb_array_elements(s.items) i where s.cur
                         group by s.business_id, coalesce(i ->> 'productId', i ->> 'itemId')) g) r
         where rn <= 3), '[]'::json),
      'expenseCategories', coalesce((
        select json_agg(json_build_object('businessId', business_id, 'category', category, 'amount', amount))
          from (select business_id, category, sum(amount) as amount from spend where cur group by 1, 2) g), '[]'::json),
      'bestDay', (select json_build_object('day', d, 'revenue', r)
                    from (select (at at time zone v_tz)::date as d, sum(total) as r from sale where cur group by 1 order by 2 desc limit 1) t)
    )
  );
end;
$$;

commit;


-- -----------------------------------------------------------------------------
-- 20261102000500_seguridad_suite.sql
-- -----------------------------------------------------------------------------
begin;

-- Seguridad de la suite antes de publicarla (auditoría S1, .audit/04-suite-bd.md).
-- · new_token() y valid_modifiers() nacieron ejecutables por PUBLIC (anon incluido): solo las usan el DEFAULT y el CHECK de
--   tablas que escribe un usuario con sesión.
-- · anon no necesita ningún permiso de tabla (solo entra por RPC): se quitan los heredados por defecto; el RLS ya los negaba.
-- · create_business: a lo más 3 negocios en revisión por cuenta (antes solo el tope de 10 en total).
-- · my_businesses: el motivo del rechazo solo lo ve el dueño, no el personal ni los pendientes.
-- · Fotos y logotipo: solo URLs https:// (o http://localhost / 127.0.0.1 del Supabase local); sin javascript:, data: ni http público.
--   El color de acento solo #rrggbb: lo ve el comensal sin sesión y la interfaz lo usa como estilo.
-- Solo cambian cuerpos, permisos y restricciones; las firmas no.

revoke execute on function public.new_token(), public.valid_modifiers(jsonb) from public, anon;
grant execute on function public.new_token(), public.valid_modifiers(jsonb) to authenticated, service_role;

-- Se valida la restricción ya: si hubiera datos viejos que no la cumplan, la migración falla en vez de dejarlos pasar.
alter table public.menu_items add constraint menu_items_photo_url
  check (photo is null or photo ~ '^(https://|http://(127\.0\.0\.1|localhost)([:/]))\S+$');
alter table public.settings add constraint settings_profile_logo_color
  check (key <> 'profile' or (
    coalesce(value ->> 'logoUrl', '') ~ '^((https://|http://(127\.0\.0\.1|localhost)([:/]))\S+)?$'
    and coalesce(value ->> 'accentColor', '') ~ '^(#[0-9a-fA-F]{6})?$'));

revoke all on all tables in schema public from anon;
alter default privileges for role postgres in schema public revoke all on tables from anon;

-- ---------------------------------------------------------------------------
-- create_business (versión de 20261102000200_restaurante.sql + tope de negocios en revisión)
-- ---------------------------------------------------------------------------
create or replace function public.create_business(p_name text, p_kind text, p_profile jsonb default '{}', p_tables int default 0) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_name text := trim(coalesce(p_name, ''));
begin
  if auth.uid() is null then raise exception 'No autorizado'; end if;
  if v_name = '' or length(v_name) > 80 then raise exception 'Nombre inválido'; end if;
  if p_kind is null or p_kind not in ('boutique', 'restaurante') then raise exception 'Giro inválido'; end if;
  if jsonb_typeof(coalesce(p_profile, '{}')) <> 'object' then raise exception 'Datos del negocio inválidos'; end if;
  if p_tables is null or p_tables < 0 or p_tables > 200 then raise exception 'Número de mesas inválido'; end if;
  -- El candado por cuenta evita pasar los topes con llamadas en paralelo.
  perform pg_advisory_xact_lock(hashtext('create_business:' || auth.uid()::text));
  -- Tope contra abuso: sin él, una sola cuenta podría llenar la base de negocios.
  if (select count(*) from public.business_members where user_id = auth.uid() and role = 'dueno') >= 10 then
    raise exception 'Llegaste al máximo de negocios por cuenta';
  end if;
  -- Bandeja de /admin: a lo más 3 negocios en revisión por cuenta.
  if (select count(*) from public.business_members m join public.businesses b on b.id = m.business_id
        cross join lateral public.membership(b) s
       where m.user_id = auth.uid() and m.role = 'dueno' and s.state = 'revision') >= 3 then
    raise exception 'Ya tienes 3 negocios en revisión: espera a que se aprueben antes de crear otro';
  end if;

  insert into public.businesses (name, kind) values (v_name, p_kind) returning id into v_id;
  perform public.seed_business_defaults(v_id);
  insert into public.business_members (user_id, business_id, role, branch)
  values (auth.uid(), v_id, 'dueno', (select id from public.branches where business_id = v_id and is_warehouse));

  -- Solo los datos de contacto y el color del formulario "Datos del negocio", cortos y como texto.
  update public.settings
     set value = value || (select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) from jsonb_each(p_profile) e (k, v)
                            where k in ('legalName', 'phone', 'email', 'instagram', 'web', 'city', 'address', 'accentColor')
                              and jsonb_typeof(v) = 'string' and length(v #>> '{}') <= 200
                              and (k <> 'accentColor' or v #>> '{}' ~ '^#[0-9a-fA-F]{6}$'))
   where business_id = v_id and key = 'profile';

  if p_kind = 'restaurante' then
    -- seed_business_defaults siembra datos de boutique: aquí sobran el catálogo de ropa, el mayoreo y los canales de envío.
    delete from public.settings where business_id = v_id and key in ('catalog', 'wholesale');
    update public.settings set value = jsonb_build_object('paymentFees', value -> 'paymentFees')
     where business_id = v_id and key = 'sales';
    insert into public.settings (business_id, key, value) values (v_id, 'restaurant', '{
      "cardAtTable": false,
      "methods": ["efectivo", "tarjeta"],
      "transfer": { "bank": "", "holder": "", "clabe": "" },
      "folioPrefix": "A"
    }'::jsonb);
    insert into public.dining_tables (business_id, name, sort)
    select v_id, 'Mesa ' || n, n from generate_series(1, p_tables) n;
  end if;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- my_businesses (versión de 20261102000200_restaurante.sql; el motivo del rechazo solo para el dueño)
-- ---------------------------------------------------------------------------
create or replace function public.my_businesses() returns json
language sql stable security definer set search_path = public as $$
  select coalesce(json_agg(json_build_object(
      'id', b.id, 'name', b.name, 'kind', b.kind, 'role', m.role, 'state', s.state, 'endsAt', s.ends_at,
      'rejectionReason', case when s.state = 'rechazada' and m.role = 'dueno' then b.suspended_reason end,
      'monthSales', case when m.role = 'dueno' then coalesce((
          select sum(o.total) from public.orders o
           where o.business_id = b.id and o.status in ('pagado', 'enviado', 'entregado')
             and o.date >= date_trunc('month', now() at time zone 'America/Mexico_City') at time zone 'America/Mexico_City'), 0)
        + coalesce((
          select sum(t.total) from public.table_orders t
           where t.business_id = b.id and t.paid_at >= date_trunc('month', now() at time zone 'America/Mexico_City') at time zone 'America/Mexico_City'), 0) end,
      'active', b.id is not distinct from p.active_business_id, 'createdAt', b.created_at
    ) order by b.created_at), '[]'::json)
    from public.business_members m
    join public.businesses b on b.id = m.business_id
    join public.profiles p on p.id = m.user_id
    cross join lateral public.membership(b) s
   where m.user_id = auth.uid()
$$;

commit;


-- -----------------------------------------------------------------------------
-- 20261103000100_rol_encargado.sql
-- -----------------------------------------------------------------------------
begin;

-- Auditoría · pendientes (1/2): rol "encargado" de boutique (vende como el vendedor y además mueve inventario).
-- Va aparte: un valor nuevo de enum no se puede usar dentro de la transacción que lo agrega.
alter type public.app_role add value if not exists 'encargado';

commit;


-- -----------------------------------------------------------------------------
-- 20261103000101_auditoria_pendientes.sql
-- -----------------------------------------------------------------------------
begin;

-- Auditoría · pendientes (2/2). IDs de .audit/01-base-de-datos.md (DB-xx) y .audit/02-aplicacion-next.md (APP-xx).
-- Requiere 20261103000100_rol_encargado.sql. Cada función parte de su definición vigente (citada) y cambia solo lo indicado.

-- ---------------------------------------------------------------------------
-- Rol encargado (boutique) · DB-03
-- ---------------------------------------------------------------------------
-- Versión de 20261102000101_multinegocio.sql con el encargado.
create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.member_role() in ('dueno', 'vendedor', 'encargado'), false)
$$;

-- Interna: solo la llaman funciones security definer.
create function public.can_move_stock() returns boolean
language sql stable set search_path = public as $$
  select coalesce(public.member_role() in ('dueno', 'encargado'), false)
$$;
revoke execute on function public.can_move_stock() from public, anon, authenticated;

-- Versión de 20261102000101_multinegocio.sql: en boutique también se asigna "encargado".
create or replace function public.set_member(p_id uuid, p_role public.app_role, p_branch text) returns public.business_members
language plpgsql security definer set search_path = public as $$
declare v public.business_members; v_business uuid := public.current_business_id(); v_kind text;
begin
  perform public.assert_member();
  if not public.is_owner() then raise exception 'Solo el dueño puede administrar el equipo'; end if;
  if p_id = auth.uid() then raise exception 'No puedes cambiar tu propio rol'; end if;
  if p_role = 'dueno' then raise exception 'Solo puede haber un dueño'; end if;
  select kind into v_kind from public.businesses where id = v_business;
  if p_role <> 'pendiente' and p_role::text <> all (case v_kind when 'restaurante' then array['mesero', 'cajero', 'cocina'] else array['vendedor', 'encargado'] end) then
    raise exception 'Ese puesto no existe en este giro';
  end if;
  if p_branch is not null and not exists (select 1 from public.branches where id = p_branch and business_id = v_business) then
    raise exception 'Sucursal inválida';
  end if;
  update public.business_members set role = p_role, branch = p_branch
   where user_id = p_id and business_id = v_business returning * into v;
  if v.user_id is null then raise exception 'Colaborador no encontrado'; end if;
  return v;
end;
$$;

-- ---------------------------------------------------------------------------
-- Inventario solo dueño o encargado (cualquier sucursal del negocio) · DB-03
-- Versiones de 20261019000300_operaciones.sql.
-- ---------------------------------------------------------------------------
create or replace function public.move_stock(p_entries jsonb, p_branch text, p_type text, p_ref text default null, p_note text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare e jsonb; cur int; v_product text; v_business uuid := public.current_business_id();
begin
  perform public.assert_member();
  if not public.can_move_stock() then raise exception 'Solo el dueño o el encargado mueven inventario'; end if;
  if p_type not in ('entrada', 'ajuste') then raise exception 'Tipo de movimiento inválido'; end if;
  if not exists (select 1 from public.branches where id = p_branch and business_id = v_business) then raise exception 'Sucursal inválida'; end if;
  for e in select value from jsonb_array_elements(p_entries) order by value ->> 'variantKey' loop
    continue when coalesce((e ->> 'qty')::int, 0) = 0;
    select product_id, qty into v_product, cur from public.stock
     where variant_key = e ->> 'variantKey' and branch = p_branch and business_id = v_business for update;
    if cur is null then raise exception 'Variante inexistente: %', e ->> 'variantKey'; end if;
    update public.stock set qty = greatest(0, qty + (e ->> 'qty')::int)
     where variant_key = e ->> 'variantKey' and branch = p_branch and business_id = v_business;
    insert into public.movements (business_id, type, product_id, variant_key, branch, qty, ref, note)
    values (v_business, p_type, v_product, e ->> 'variantKey', p_branch,
            greatest(-cur, (e ->> 'qty')::int), p_ref, p_note);
  end loop;
end;
$$;

create or replace function public.transfer_stock(p_entries jsonb, p_from text, p_to text) returns void
language plpgsql security definer set search_path = public as $$
declare
  e jsonb; cur int; v_product text;
  v_business uuid := public.current_business_id();
  v_ref text := 'TR-' || to_char(now(), 'YYMMDDHH24MISS');
  v_from_name text;
  v_to_name text;
begin
  perform public.assert_member();
  if not public.can_move_stock() then raise exception 'Solo el dueño o el encargado mueven inventario'; end if;
  if p_from = p_to then raise exception 'Elige ubicaciones distintas'; end if;
  select name into v_from_name from public.branches where id = p_from and business_id = v_business;
  select name into v_to_name from public.branches where id = p_to and business_id = v_business;
  if v_from_name is null or v_to_name is null then raise exception 'Sucursal inválida'; end if;
  for e in select value from jsonb_array_elements(p_entries) order by value ->> 'variantKey' loop
    continue when coalesce((e ->> 'qty')::int, 0) <= 0;
    -- Bloquea origen y destino en el mismo orden para que dos traspasos opuestos no se interbloqueen
    perform 1 from public.stock
     where variant_key = e ->> 'variantKey' and branch in (p_from, p_to) and business_id = v_business
     order by branch for update;
    select product_id, qty into v_product, cur from public.stock
     where variant_key = e ->> 'variantKey' and branch = p_from and business_id = v_business;
    if coalesce(cur, 0) < (e ->> 'qty')::int then raise exception 'Sin existencia suficiente para traspasar %', e ->> 'variantKey'; end if;
    update public.stock set qty = qty + (e ->> 'qty')::int
     where variant_key = e ->> 'variantKey' and branch = p_to and business_id = v_business;
    if not found then raise exception 'Variante inexistente en el destino: %', e ->> 'variantKey'; end if;
    update public.stock set qty = qty - (e ->> 'qty')::int
     where variant_key = e ->> 'variantKey' and branch = p_from and business_id = v_business;
    insert into public.movements (business_id, type, product_id, variant_key, branch, qty, ref, note) values
      (v_business, 'traspaso', v_product, e ->> 'variantKey', p_from, -(e ->> 'qty')::int, v_ref, 'Hacia ' || v_to_name),
      (v_business, 'traspaso', v_product, e ->> 'variantKey', p_to, (e ->> 'qty')::int, v_ref, 'Desde ' || v_from_name);
  end loop;
end;
$$;

create or replace function public.set_stock_count(p_branch text, p_entries jsonb, p_note text default 'Conteo físico')
returns int
language plpgsql security definer set search_path = public as $$
declare e jsonb; cur int; v_product text; changed int := 0; v_business uuid := public.current_business_id();
begin
  perform public.assert_member();
  if not public.can_move_stock() then raise exception 'Solo el dueño o el encargado mueven inventario'; end if;
  if not exists (select 1 from public.branches where id = p_branch and business_id = v_business) then raise exception 'Sucursal inválida'; end if;
  for e in select value from jsonb_array_elements(p_entries) order by value ->> 'variantKey' loop
    if (e ->> 'qty')::int < 0 then raise exception 'La existencia no puede ser negativa'; end if;
    select product_id, qty into v_product, cur from public.stock
     where variant_key = e ->> 'variantKey' and branch = p_branch and business_id = v_business for update;
    if cur is null then raise exception 'Variante inexistente: %', e ->> 'variantKey'; end if;
    continue when cur = (e ->> 'qty')::int;
    update public.stock set qty = (e ->> 'qty')::int
     where variant_key = e ->> 'variantKey' and branch = p_branch and business_id = v_business;
    insert into public.movements (business_id, type, product_id, variant_key, branch, qty, note)
    values (v_business, 'ajuste', v_product, e ->> 'variantKey', p_branch, (e ->> 'qty')::int - cur, p_note);
    changed := changed + 1;
  end loop;
  return changed;
end;
$$;

-- ---------------------------------------------------------------------------
-- Cancelar pedidos solo dueño o encargado (APP-11); la devolución suma por variante y bloquea en orden fijo (DB-08)
-- Versión de 20261020000200_decisiones.sql.
-- ---------------------------------------------------------------------------
create or replace function public.set_order_status(p_order text, p_status text, p_shipping jsonb default null)
returns public.orders
language plpgsql security definer set search_path = public as $$
declare v public.orders; prev text; v_pickup boolean; v_business uuid := public.current_business_id(); r record; v_product text;
begin
  perform public.assert_member();
  if p_status = 'cancelado' and not public.can_move_stock() then raise exception 'Solo el dueño o el encargado cancelan pedidos'; end if;
  select status, pickup into prev, v_pickup from public.orders where id = p_order and business_id = v_business for update;
  if prev is null then raise exception 'Pedido no encontrado'; end if;
  if prev = 'cancelado' then raise exception 'El pedido ya está cancelado'; end if;
  if not (case p_status
            when 'cancelado' then prev <> 'entregado'
            when 'enviado' then prev = 'pagado' and not v_pickup
            when 'entregado' then prev = 'enviado' or (prev = 'pagado' and v_pickup)
            else false
          end) then
    raise exception 'No se puede cambiar el pedido de % a %', prev, p_status;
  end if;

  update public.orders
     set status = p_status,
         shipping_info = case when p_shipping is null then shipping_info else coalesce(shipping_info, '{}'::jsonb) || p_shipping end
   where id = p_order and business_id = v_business
  returning * into v;

  if p_status = 'cancelado' then
    for r in select x ->> 'variantKey' as vk, sum((x ->> 'qty')::int) as qty
               from jsonb_array_elements(v.items) x group by 1 order by 1 loop
      update public.stock set qty = qty + r.qty
       where variant_key = r.vk and branch = v.branch and business_id = v_business
      returning product_id into v_product;
      continue when not found;
      insert into public.movements (business_id, type, product_id, variant_key, branch, qty, ref, note)
      values (v_business, 'cancelacion', v_product, r.vk, v.branch, r.qty, v.folio, 'Regreso a inventario por cancelación');
    end loop;
  end if;
  return v;
end;
$$;

-- ---------------------------------------------------------------------------
-- add_payment guarda solo method, amount y note del cliente · APP-11
-- Versión de 20261020000100_correcciones.sql.
-- ---------------------------------------------------------------------------
create or replace function public.add_payment(p_order text, p_payment jsonb) returns public.orders
language plpgsql security definer set search_path = public as $$
declare v public.orders; v_paid numeric; v_due numeric; v_business uuid := public.current_business_id();
begin
  perform public.assert_member();
  if coalesce((p_payment ->> 'amount')::numeric, 0) <= 0 then raise exception 'Monto inválido'; end if;
  select total - coalesce((select sum((x ->> 'amount')::numeric) from jsonb_array_elements(payments) x), 0)
    into v_due from public.orders where id = p_order and business_id = v_business and status <> 'cancelado' for update;
  if v_due is null then raise exception 'Pedido no encontrado o cancelado'; end if;
  if (p_payment ->> 'amount')::numeric > v_due then raise exception 'El pago excede el saldo pendiente'; end if;
  update public.orders
     set payments = payments || jsonb_build_array(
           jsonb_strip_nulls(jsonb_build_object('method', p_payment -> 'method', 'amount', p_payment -> 'amount', 'note', p_payment -> 'note'))
           || jsonb_build_object('id', gen_random_uuid()::text, 'date', now()))
   where id = p_order and business_id = v_business and status <> 'cancelado'
  returning * into v;
  if v.id is null then raise exception 'Pedido no encontrado o cancelado'; end if;
  select coalesce(sum((x ->> 'amount')::numeric), 0) into v_paid from jsonb_array_elements(v.payments) x;
  if v_paid >= v.total and v.status in ('pendiente', 'apartado') then
    update public.orders set status = 'pagado' where id = p_order returning * into v;
  elsif v_paid > 0 and v.status = 'pendiente' then
    update public.orders set status = 'apartado' where id = p_order returning * into v;
  end if;
  return v;
end;
$$;

-- ---------------------------------------------------------------------------
-- Renglones de pedidos y cotizaciones · DB-04, DB-08, DB-10
-- ---------------------------------------------------------------------------
-- Interna, compartida por create_order y save_quote. Para todos: 1..200 renglones, sin variantKey repetido, qty entera > 0
-- y unitPrice finito >= 0. Para quien no es dueño, además: el nivel sale de settings (nunca del payload), sus piezas mínimas
-- se cumplen salvo la regla de distribuidor (tierFor/distributorRule en src/lib/wholesale.ts) y el precio no baja del piso
-- del nivel (tierPrice).
create function public.check_sale_items(p_business uuid, p_items jsonb, p_tier_id text, p_customer text) returns void
language plpgsql stable set search_path = public as $$
declare
  it jsonb; v_qty numeric; v_price numeric; v_pieces numeric := 0;
  v_tier jsonb; v_dist numeric; v_disc numeric := 0; v_catalog numeric; v_min numeric;
begin
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) = 0 then raise exception 'El pedido no tiene productos'; end if;
  if jsonb_array_length(p_items) > 200 then raise exception 'El pedido admite hasta 200 renglones'; end if;
  if (select count(distinct x ->> 'variantKey') from jsonb_array_elements(p_items) x) < jsonb_array_length(p_items) then
    raise exception 'Producto repetido en el pedido';
  end if;
  for it in select value from jsonb_array_elements(p_items) loop
    v_qty := (it ->> 'qty')::numeric;
    v_price := (it ->> 'unitPrice')::numeric;
    -- NaN es mayor que todo en numeric: los rangos cerrados descartan NaN e infinitos
    if v_qty is null or v_qty not between 1 and 2147483647 or v_qty <> trunc(v_qty) then raise exception 'Cantidad inválida'; end if;
    if v_price is null or not (v_price >= 0 and v_price < 'Infinity') then raise exception 'Precio inválido'; end if;
    v_pieces := v_pieces + v_qty;
  end loop;

  if public.is_owner() then return; end if;

  if nullif(p_tier_id, '') is not null then
    select t, coalesce((s.value ->> 'distributorCustomerMin')::numeric, 0) into v_tier, v_dist
      from public.settings s, jsonb_array_elements(coalesce(s.value -> 'tiers', '[]'::jsonb)) t
     where s.business_id = p_business and s.key = 'wholesale' and t ->> 'id' = p_tier_id;
    if v_tier is null then raise exception 'Nivel de mayoreo inválido'; end if;
    if v_pieces < coalesce((v_tier ->> 'minPieces')::numeric, 0)
       and not (v_dist > 0 and v_pieces >= v_dist and exists (
         select 1 from public.customers where id = p_customer and business_id = p_business and type = 'distribuidor')) then
      raise exception 'El pedido no alcanza las piezas mínimas de ese nivel de mayoreo';
    end if;
    v_disc := coalesce((v_tier ->> 'discount')::numeric, 0);
  end if;

  for it in select value from jsonb_array_elements(p_items) loop
    select pr.price into v_catalog
      from public.stock s join public.products pr on pr.id = s.product_id
     where s.variant_key = it ->> 'variantKey' and s.business_id = p_business
     limit 1;
    if v_catalog is null then raise exception 'Producto no encontrado: %', it ->> 'variantKey'; end if;
    -- Mismo cálculo que tierPrice en src/lib/wholesale.ts
    v_min := case when v_disc > 0 then round(v_catalog * (1 - v_disc) / 5) * 5 else v_catalog end;
    if (it ->> 'unitPrice')::numeric < v_min then raise exception 'Precio menor al de catálogo: solo el dueño puede cambiarlo'; end if;
  end loop;
end;
$$;
revoke execute on function public.check_sale_items(uuid, jsonb, text, text) from public, anon, authenticated;

-- Versión de 20261102000101_multinegocio.sql: los renglones, el nivel y el piso de precio pasan a check_sale_items.
CREATE OR REPLACE FUNCTION public.create_order(p jsonb)
 RETURNS orders
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v public.orders;
  v_business uuid := public.current_business_id();
  v_owner boolean := public.is_owner();
  it jsonb;
  cur int;
  br text := p ->> 'branch';
  v_customer text := nullif(p ->> 'customerId', '');
  v_subtotal numeric := 0;
  v_discount numeric := coalesce((p ->> 'discount')::numeric, 0);
  v_shipping numeric := coalesce((p ->> 'shipping')::numeric, 0);
  v_total numeric;
  v_payments jsonb;
  v_paid numeric;
  v_folio text;
  v_my_branch text;
  v_items jsonb;
  v_costs jsonb := '{}'::jsonb;
  v_seller text;
  v_status text;
begin
  perform public.assert_member();
  perform public.check_sale_items(v_business, p -> 'items', p ->> 'tierId', v_customer);
  if not exists (select 1 from public.branches where id = br and business_id = v_business) then raise exception 'Sucursal inválida'; end if;
  if v_customer is not null and not exists (select 1 from public.customers where id = v_customer and business_id = v_business) then
    raise exception 'Cliente inválido';
  end if;

  -- abs(x) >= 'Infinity' es verdadero para NaN e infinitos (NaN es mayor que todo en numeric)
  if abs(v_discount) >= 'Infinity'::numeric then raise exception 'Descuento inválido'; end if;
  if abs(v_shipping) >= 'Infinity'::numeric then raise exception 'Envío inválido'; end if;
  if exists (select 1 from jsonb_array_elements(coalesce(p -> 'payments', '[]'::jsonb)) x
              where abs((x ->> 'amount')::numeric) >= 'Infinity'::numeric) then
    raise exception 'Monto de pago inválido';
  end if;

  -- Los vendedores solo pueden vender en mostrador de su sucursal asignada
  if p ->> 'channel' = 'tienda' and not v_owner then
    select branch into v_my_branch from public.business_members where user_id = auth.uid() and business_id = v_business;
    if br is distinct from v_my_branch then
      raise exception 'Solo puedes vender en tu sucursal asignada';
    end if;
  end if;

  select coalesce(jsonb_agg(x - 'unitCost' order by n), '[]'::jsonb) into v_items
    from jsonb_array_elements(p -> 'items') with ordinality t(x, n);

  -- Orden fijo de bloqueo para evitar interbloqueos entre ventas simultáneas
  for it in select value from jsonb_array_elements(p -> 'items') order by value ->> 'variantKey' loop
    select qty into cur from public.stock
     where variant_key = it ->> 'variantKey' and branch = br and business_id = v_business for update;
    if coalesce(cur, 0) < (it ->> 'qty')::int then
      raise exception 'Sin existencia suficiente: % % talla % (hay %)', it ->> 'name', it ->> 'color', it ->> 'size', coalesce(cur, 0);
    end if;
    update public.stock set qty = qty - (it ->> 'qty')::int
     where variant_key = it ->> 'variantKey' and branch = br and business_id = v_business;
    v_subtotal := v_subtotal + (it ->> 'qty')::int * (it ->> 'unitPrice')::numeric;
    v_costs := v_costs || jsonb_build_object(it ->> 'variantKey', coalesce(
      (select pc.cost from public.stock s join public.product_costs pc on pc.product_id = s.product_id
        where s.variant_key = it ->> 'variantKey' and s.branch = br and s.business_id = v_business), 0));
  end loop;

  if v_discount < 0 or v_discount > v_subtotal then raise exception 'Descuento inválido'; end if;
  if v_shipping < 0 then raise exception 'Envío inválido'; end if;
  v_total := v_subtotal - v_discount + v_shipping;
  select coalesce(jsonb_agg(x || jsonb_build_object('id', gen_random_uuid()::text, 'date', now())), '[]'::jsonb)
    into v_payments
  from jsonb_array_elements(coalesce(p -> 'payments', '[]'::jsonb)) x
  where (x ->> 'amount')::numeric > 0;
  select coalesce(sum((x ->> 'amount')::numeric), 0) into v_paid from jsonb_array_elements(v_payments) x;
  if v_paid > v_total then raise exception 'Los pagos exceden el total del pedido'; end if;

  select name into v_seller from public.profiles where id = auth.uid();
  v_status := case
    when v_paid >= v_total and p ->> 'channel' = 'tienda' and p ->> 'status' = 'entregado' then 'entregado'
    when v_paid >= v_total then 'pagado'
    when v_paid > 0 then 'apartado'
    else 'pendiente'
  end;

  -- Folio consecutivo del negocio
  update public.businesses set next_order_folio = next_order_folio + 1
   where id = v_business
  returning order_prefix || (next_order_folio - 1)::text into v_folio;

  insert into public.orders (business_id, folio, channel, customer_id, customer_name, branch, items, subtotal, discount, shipping, total,
                             payments, status, shipping_info, notes, pickup, quote_id, tier_id, seller)
  values (
    v_business, v_folio, p ->> 'channel', v_customer, p ->> 'customerName', br, v_items,
    v_subtotal, v_discount, v_shipping, v_total, v_payments,
    v_status,
    p -> 'shippingInfo', p ->> 'notes', coalesce((p ->> 'pickup')::boolean, false), p ->> 'quoteId', p ->> 'tierId', v_seller
  )
  returning * into v;

  insert into public.order_costs (order_id, business_id, costs) values (v.id, v_business, v_costs);

  insert into public.movements (business_id, type, product_id, variant_key, branch, qty, ref)
  select v_business, 'venta', s.product_id, s.variant_key, br, -(x ->> 'qty')::int, v_folio
  from jsonb_array_elements(p -> 'items') x
  join public.stock s on s.variant_key = x ->> 'variantKey' and s.branch = br and s.business_id = v_business;

  return v;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Cotizaciones · DB-02, DB-04, APP-03
-- ---------------------------------------------------------------------------
drop policy "equipo actualiza cotizaciones" on public.quotes;
revoke update on public.quotes from authenticated;

-- El único cambio de estado desde la app. "convertida" solo la pone convert_quote.
create function public.set_quote_status(p_id text, p_status text) returns public.quotes
language plpgsql security definer set search_path = public as $$
declare v public.quotes; v_business uuid := public.current_business_id();
begin
  perform public.assert_member();
  select * into v from public.quotes where id = p_id and business_id = v_business for update;
  if v.id is null then raise exception 'Cotización no encontrada'; end if;
  if v.status = 'convertida' or p_status = 'convertida' then raise exception 'La cotización ya es un pedido'; end if;
  if p_status is null or p_status not in ('borrador', 'enviada', 'aceptada', 'rechazada') then raise exception 'Estado de cotización inválido'; end if;
  update public.quotes set status = p_status where id = p_id and business_id = v_business returning * into v;
  return v;
end;
$$;
revoke execute on function public.set_quote_status(text, text) from public, anon, authenticated;
grant execute on function public.set_quote_status(text, text) to authenticated;

-- Versión de 20261025000100_plan_unico.sql: valida todo número y recalcula los importes en el servidor.
create or replace function public.save_quote(p jsonb) returns public.quotes
language plpgsql security definer set search_path = public as $$
declare
  v public.quotes; v_business uuid := public.current_business_id(); v_folio text; v_items jsonb;
  v_shipping numeric := (p ->> 'shipping')::numeric;
  v_deposit numeric := (p ->> 'depositPct')::numeric;
  v_list numeric; v_subtotal numeric;
begin
  perform public.assert_member();
  if not exists (select 1 from public.customers where id = p ->> 'customerId' and business_id = v_business) then
    raise exception 'Cliente inválido';
  end if;
  perform public.check_sale_items(v_business, p -> 'items', p ->> 'tierId', p ->> 'customerId');
  if exists (select 1 from jsonb_array_elements(p -> 'items') x
              where not coalesce((x ->> 'listPrice')::numeric >= 0 and (x ->> 'listPrice')::numeric < 'Infinity', false)) then
    raise exception 'Precio de lista inválido';
  end if;
  if v_shipping is null or not (v_shipping >= 0 and v_shipping < 'Infinity') then raise exception 'Envío inválido'; end if;
  if v_deposit is null or v_deposit not between 0 and 1 then raise exception 'Anticipo inválido'; end if;
  -- La app solo guarda borradores o cotizaciones enviadas (src/app/mayoreo/nueva/page.tsx); el resto va por set_quote_status.
  if p ->> 'status' is null or p ->> 'status' not in ('borrador', 'enviada') then raise exception 'Estado de cotización inválido'; end if;
  -- Mismas fórmulas que mayoreo/nueva: subtotal = Σ qty·unitPrice, descuento = lista − subtotal, total = subtotal + envío.
  select sum((x ->> 'qty')::numeric * (x ->> 'listPrice')::numeric), sum((x ->> 'qty')::numeric * (x ->> 'unitPrice')::numeric)
    into v_list, v_subtotal
    from jsonb_array_elements(p -> 'items') x;
  select coalesce(jsonb_agg(x - 'unitCost' order by n), '[]'::jsonb) into v_items
    from jsonb_array_elements(p -> 'items') with ordinality t(x, n);
  if nullif(p ->> 'id', '') is not null then
    update public.quotes set
      valid_until = (p ->> 'validUntil')::timestamptz, customer_id = p ->> 'customerId', customer_name = p ->> 'customerName',
      items = v_items, tier_id = p ->> 'tierId', subtotal_list = v_list,
      discount = v_list - v_subtotal, subtotal = v_subtotal, shipping = v_shipping,
      total = v_subtotal + v_shipping, deposit_pct = v_deposit, status = p ->> 'status', notes = p ->> 'notes'
    where id = p ->> 'id' and business_id = v_business and status <> 'convertida'
    returning * into v;
    if v.id is not null then return v; end if;
    if exists (select 1 from public.quotes where id = p ->> 'id' and business_id = v_business and status = 'convertida') then
      raise exception 'La cotización ya es un pedido';
    end if;
  end if;

  update public.businesses set next_quote_folio = next_quote_folio + 1
   where id = v_business
  returning quote_prefix || lpad((next_quote_folio - 1)::text, 4, '0') into v_folio;

  insert into public.quotes (business_id, folio, valid_until, customer_id, customer_name, items, tier_id, subtotal_list, discount, subtotal,
                             shipping, total, deposit_pct, status, notes)
  values (v_business, v_folio, (p ->> 'validUntil')::timestamptz, p ->> 'customerId',
          p ->> 'customerName', v_items, p ->> 'tierId', v_list, v_list - v_subtotal,
          v_subtotal, v_shipping, v_subtotal + v_shipping, v_deposit,
          p ->> 'status', p ->> 'notes')
  returning * into v;
  return v;
end;
$$;

alter table public.orders add constraint orders_total_valido check (total >= 0 and total <> 'NaN');
alter table public.quotes add constraint quotes_total_valido check (total >= 0 and total <> 'NaN'),
                          add constraint quotes_deposit_pct_valido check (deposit_pct between 0 and 1);

-- ---------------------------------------------------------------------------
-- Bitácora de los datos de cobro de la plataforma · DB-06 (la app sigue con su UPDATE directo)
-- ---------------------------------------------------------------------------
create table public.platform_settings_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor uuid,
  old jsonb,
  new jsonb
);
alter table public.platform_settings_log enable row level security;
revoke all on public.platform_settings_log from anon, authenticated;

create function public.log_platform_settings() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.platform_settings_log (actor, old, new) values (auth.uid(), to_jsonb(old), to_jsonb(new));
  return null;
end;
$$;
revoke execute on function public.log_platform_settings() from public, anon, authenticated;

create trigger platform_settings_log after update on public.platform_settings
  for each row execute function public.log_platform_settings();

-- ---------------------------------------------------------------------------
-- Prefijos de folio · DB-09 (versión de 20261021000100_membresias.sql)
-- ---------------------------------------------------------------------------
-- Sin dígito final: con "V-1" el folio 1001 sería "V-11001", igual que el 11001 de "V-".
create or replace function public.update_business(p_name text, p_order_prefix text, p_quote_prefix text)
returns public.businesses
language plpgsql security definer set search_path = public as $$
declare
  v public.businesses;
  v_name text := trim(coalesce(p_name, ''));
  v_order text := trim(coalesce(p_order_prefix, ''));
  v_quote text := trim(coalesce(p_quote_prefix, ''));
begin
  perform public.assert_member();
  if not public.is_owner() then raise exception 'Solo el dueño puede editar el negocio'; end if;
  if v_name = '' then raise exception 'El nombre del negocio es obligatorio'; end if;
  if v_order = '' or v_quote = '' then raise exception 'Los prefijos de folio no pueden estar vacíos'; end if;
  if length(v_order) > 10 or length(v_quote) > 10 then raise exception 'Los prefijos de folio admiten hasta 10 caracteres'; end if;
  if v_order !~ '^[A-Za-z0-9-]+$' or v_quote !~ '^[A-Za-z0-9-]+$' then
    raise exception 'Los prefijos de folio solo admiten letras, números y guion';
  end if;
  if v_order ~ '[0-9]$' or v_quote ~ '[0-9]$' then raise exception 'El prefijo debe terminar en letra o guion'; end if;
  update public.businesses set name = v_name, order_prefix = v_order, quote_prefix = v_quote
   where id = public.current_business_id()
  returning * into v;
  return v;
end;
$$;

-- ---------------------------------------------------------------------------
-- admin_mark_paid con topes · DB-13 (versión de 20261025000100_plan_unico.sql)
-- ---------------------------------------------------------------------------
create or replace function public.admin_mark_paid(p_business uuid, p_months int, p_amount numeric, p_note text)
returns void
language plpgsql security definer set search_path = public as $$
declare b public.businesses; v_paid timestamptz;
begin
  perform public.assert_platform_admin();
  if p_months is null or p_months not between 1 and 24 then raise exception 'Meses inválidos'; end if;
  if p_amount is not null and not (p_amount >= 0 and p_amount < 'Infinity') then raise exception 'Monto inválido'; end if;
  if length(p_note) > 500 then raise exception 'La nota admite hasta 500 caracteres'; end if;
  select * into b from public.businesses where id = p_business for update;
  if b.id is null then raise exception 'Negocio no encontrado'; end if;
  v_paid := greatest(b.paid_until, now()) + make_interval(months => p_months);
  update public.businesses set paid_until = v_paid where id = p_business;
  insert into public.membership_events (business_id, actor, action, paid_until, amount, note)
  values (p_business, auth.uid(), 'pago', v_paid, nullif(p_amount, 0), p_note);
end;
$$;

-- ---------------------------------------------------------------------------
-- Logos: leer la carpeta exige membresía con acceso · DB-14 (versión de 20261019000400_storage.sql)
-- ---------------------------------------------------------------------------
drop policy "equipo lee logos de su negocio" on storage.objects;
create policy "equipo lee logos de su negocio" on storage.objects
  for select to authenticated
  using (bucket_id = 'logos' and (storage.foldername(name))[1] = (select public.current_business_id())::text
         and (select public.member_role()) is not null);

-- ---------------------------------------------------------------------------
-- Permisos de ejecución por defecto · DB-15
-- ---------------------------------------------------------------------------
-- El EXECUTE a PUBLIC es un default global: un "in schema public" no lo quita (probado). anon y authenticated sí son
-- defaults del esquema (los pone Supabase). Desde aquí toda función nueva necesita su grant explícito.
alter default privileges for role postgres revoke execute on functions from public;
alter default privileges for role postgres in schema public revoke execute on functions from anon, authenticated;
-- Funciones de trigger: el trigger no necesita EXECUTE de quien inserta.
revoke execute on function public.handle_new_user(), public.ensure_stock_rows(), public.ensure_branch_stock_rows() from authenticated;

-- ---------------------------------------------------------------------------
-- Índices en llaves foráneas · DB-12 (parcial)
-- ---------------------------------------------------------------------------
create index if not exists orders_branch_idx on public.orders (branch);
create index if not exists movements_branch_idx on public.movements (branch);
create index if not exists expenses_branch_idx on public.expenses (branch);
create index if not exists quotes_customer_idx on public.quotes (customer_id);
create index if not exists business_members_branch_idx on public.business_members (branch);

commit;


-- -----------------------------------------------------------------------------
-- 20261103000200_mesas_rls.sql
-- -----------------------------------------------------------------------------
begin;

-- Mesas: solo el dueño de un negocio de giro 'restaurante' las crea, edita y borra.
-- Antes bastaba ser dueño: un dueño de boutique podía crear mesas en su negocio. La lectura (personal) no cambia.
-- No toca la FK de table_orders: una mesa con pedidos sigue sin poder borrarse, y el borrado en cascada del negocio sigue igual.

create function public.is_restaurant_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.is_owner()
    and exists (select 1 from public.businesses where id = public.current_business_id() and kind = 'restaurante'), false)
$$;
-- Las políticas se evalúan con el rol de quien consulta: necesita EXECUTE (los defaults ya no lo dan).
grant execute on function public.is_restaurant_owner() to authenticated;

drop policy "dueño gestiona mesas" on public.dining_tables;
create policy "dueño de restaurante gestiona mesas" on public.dining_tables for all to authenticated
  using (business_id = (select public.current_business_id()) and (select public.is_restaurant_owner()))
  with check (business_id = (select public.current_business_id()) and (select public.is_restaurant_owner()));

commit;


-- -----------------------------------------------------------------------------
-- 20261105000100_catalogo.sql
-- -----------------------------------------------------------------------------
begin;

-- Catálogo de boutique · F1 (PDF por tipo de catálogo) y F2 (catálogo público con carrito y solicitudes).
-- Requiere 20261103000101_auditoria_pendientes.sql (can_move_stock, check_sale_items, save_quote) y 20261102000200_restaurante.sql (new_token, invite_attempts).
-- · Dueño y encargado gestionan fotos, token, PDF y solicitudes; el vendedor no.
-- · Lo público solo entra por public_catalog / catalog_request_status (anon) y place_catalog_request (solo service_role, vía la Edge Function catalogo-solicitud).
-- · catalog_items es la única fuente de lo publicable: no expone cantidades, costos ni datos de clientes.
-- Desde 20261103000101 toda función nueva nace sin EXECUTE para anon/authenticated: cada una lleva su grant explícito.

-- ---------------------------------------------------------------------------
-- Fotos de producto: bucket público `productos`, ruta {business_id}/{product_id}.jpg
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('productos', 'productos', true, 2097152, array['image/jpeg', 'image/png'])
on conflict (id) do update
  set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- can_move_stock() no es ejecutable por authenticated (las políticas corren con su rol): se usa member_role() directo.
create policy "dueño o encargado lee fotos de producto" on storage.objects
  for select to authenticated
  using (bucket_id = 'productos' and (select public.member_role()) in ('dueno', 'encargado')
         and (storage.foldername(name))[1] = (select public.current_business_id())::text);
create policy "dueño o encargado sube fotos de producto" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'productos' and (select public.member_role()) in ('dueno', 'encargado')
              and (storage.foldername(name))[1] = (select public.current_business_id())::text);
create policy "dueño o encargado reemplaza fotos de producto" on storage.objects
  for update to authenticated
  using (bucket_id = 'productos' and (select public.member_role()) in ('dueno', 'encargado')
         and (storage.foldername(name))[1] = (select public.current_business_id())::text)
  with check (bucket_id = 'productos' and (select public.member_role()) in ('dueno', 'encargado')
              and (storage.foldername(name))[1] = (select public.current_business_id())::text);
create policy "dueño o encargado borra fotos de producto" on storage.objects
  for delete to authenticated
  using (bucket_id = 'productos' and (select public.member_role()) in ('dueno', 'encargado')
         and (storage.foldername(name))[1] = (select public.current_business_id())::text);

-- El encargado no puede hacer UPDATE en products (política solo del dueño): esta RPC toca únicamente image_url.
-- La URL debe ser exactamente la del objeto {negocio}/{producto}.jpg del bucket `productos` (con ?v=<número> opcional
-- para saltar el caché). null quita la foto.
create function public.set_product_photo(p_product text, p_url text) returns void
language plpgsql security definer set search_path = public as $$
declare v_business uuid := public.current_business_id();
begin
  perform public.assert_member();
  if not public.can_move_stock() then raise exception 'Solo el dueño o el encargado cambian las fotos'; end if;
  if p_url is not null and p_url !~ ('^(https://|http://(127\.0\.0\.1|localhost)[:/])[^\s?#]+/storage/v1/object/public/productos/'
                                      || v_business::text || '/' || p_product || '\.jpg(\?v=[0-9]{1,16})?$') then
    raise exception 'La foto debe estar en el bucket de productos de este negocio';
  end if;
  -- shortcut: no se fija el host de la URL (SQL no conoce el de Storage); quien consuma image_url en el servidor debe leer
  -- el objeto {negocio}/{producto}.jpg con service_role en vez de pedir la URL.
  if p_url is not null and not exists (select 1 from storage.objects where bucket_id = 'productos' and name = v_business::text || '/' || p_product || '.jpg') then
    raise exception 'Primero sube la foto al bucket de productos';
  end if;
  update public.products set image_url = p_url where id = p_product and business_id = v_business;
  if not found then raise exception 'Producto no encontrado'; end if;
end;
$$;
revoke execute on function public.set_product_photo(text, text) from public, anon, authenticated;
grant execute on function public.set_product_photo(text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Token del catálogo público (como qr_token de las mesas)
-- ---------------------------------------------------------------------------
alter table public.businesses add column catalog_token text not null unique default public.new_token();
-- Como invite_code, lo lee todo el equipo del negocio (select * de businesses, RLS "equipo lee su negocio"); nadie lo escribe
-- directo (no hay política de UPDATE): solo regenerate_catalog_token(). shortcut: un vendedor ve el enlace público; ocultarlo
-- exigiría mover el token a su propia tabla y cambiar el select("*") de src/lib/store.ts.

create function public.regenerate_catalog_token() returns text
language plpgsql security definer set search_path = public as $$
declare v_token text;
begin
  perform public.assert_member();
  if not public.is_owner() then raise exception 'Solo el dueño puede regenerar el enlace del catálogo'; end if;
  update public.businesses set catalog_token = public.new_token() where id = public.current_business_id()
  returning catalog_token into v_token;
  return v_token;
end;
$$;
revoke execute on function public.regenerate_catalog_token() from public, anon, authenticated;
grant execute on function public.regenerate_catalog_token() to authenticated;

-- ---------------------------------------------------------------------------
-- Fuente única de lo publicable
-- ---------------------------------------------------------------------------
-- Niveles de mayoreo publicables (orden por piezas); [] si el mayoreo está apagado. Sin descuentos ni reglas de distribuidor.
create function public.catalog_tiers(p_business uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select case when coalesce((s.value ->> 'enabled')::boolean, false) then coalesce((
      select jsonb_agg(jsonb_build_object('id', t ->> 'id', 'name', t ->> 'name', 'minPieces', (t ->> 'minPieces')::int,
                                          'description', coalesce(t ->> 'description', '')) order by (t ->> 'minPieces')::numeric)
        from jsonb_array_elements(coalesce(s.value -> 'tiers', '[]'::jsonb)) t), '[]'::jsonb)
    else '[]'::jsonb end
  from (select 1) x left join public.settings s on s.business_id = p_business and s.key = 'wholesale'
$$;
revoke execute on function public.catalog_tiers(uuid) from public, anon, authenticated;
grant execute on function public.catalog_tiers(uuid) to service_role;

-- Productos publicables de un negocio boutique: activos, con foto y con existencias en el almacén; de cada uno solo las
-- variantes (color × talla actuales) con piezas. No devuelve cantidades ni costos. 'menudeo' = precio de lista; 'mayoreo'
-- (solo si settings.wholesale.enabled) agrega prices = {tierId: precio} con la fórmula de tierPrice (src/lib/wholesale.ts).
-- Solo service_role (PDF, cron) y las RPC internas; la API pública pasa por public_catalog.
create function public.catalog_items(p_business uuid, p_kind text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_tiers jsonb := public.catalog_tiers(p_business); v_cfg jsonb;
begin
  if p_kind not in ('menudeo', 'mayoreo') or (p_kind = 'mayoreo' and v_tiers = '[]'::jsonb) then return '[]'::jsonb; end if;
  if not exists (select 1 from public.businesses where id = p_business and kind = 'boutique') then return '[]'::jsonb; end if;
  select coalesce(value -> 'tiers', '[]'::jsonb) into v_cfg from public.settings where business_id = p_business and key = 'wholesale';
  return coalesce((
    select jsonb_agg(jsonb_build_object(
        'id', p.id, 'sku', p.sku, 'name', p.name, 'brand', p.brand, 'category', p.category, 'imageUrl', p.image_url,
        'price', p.price,
        'prices', case when p_kind = 'mayoreo' then (
            select jsonb_object_agg(t ->> 'id', case when coalesce((t ->> 'discount')::numeric, 0) > 0
                     then round(p.price * (1 - (t ->> 'discount')::numeric) / 5) * 5 else p.price end)
              from jsonb_array_elements(v_cfg) t
             where exists (select 1 from jsonb_array_elements(v_tiers) pt where pt ->> 'id' = t ->> 'id')) end,
        'variants', v.variants) order by p.category, p.name, p.id)
      from public.products p
      cross join lateral (
        select jsonb_agg(jsonb_build_object('variantKey', k.key, 'color', c.value ->> 'name', 'hex', c.value ->> 'hex', 'size', sz.size)
                         order by c.n, sz.n) as variants
          from jsonb_array_elements(p.colors) with ordinality c (value, n)
          cross join unnest(p.sizes) with ordinality sz (size, n)
          cross join lateral (select p.id || '|' || (c.value ->> 'name') || '|' || sz.size as key) k
         where exists (select 1 from public.stock s join public.branches w on w.id = s.branch
                        where s.variant_key = k.key and s.business_id = p_business and w.is_warehouse and s.qty > 0)) v
     where p.business_id = p_business and p.active and nullif(p.image_url, '') is not null and v.variants is not null), '[]'::jsonb);
end;
$$;
revoke execute on function public.catalog_items(uuid, text) from public, anon, authenticated;
grant execute on function public.catalog_items(uuid, text) to service_role;

-- Huella de lo que aparece en el catálogo (productos, fotos, precios, variantes) más la portada (nombre, logo, niveles).
create function public.catalog_fingerprint(p_business uuid, p_kind text) returns text
language sql stable security definer set search_path = public as $$
  select md5(jsonb_build_object(
    'items', public.catalog_items(p_business, p_kind),
    'name', (select name from public.businesses where id = p_business),
    'logo', (select value ->> 'logoUrl' from public.settings where business_id = p_business and key = 'profile'),
    'tiers', case when p_kind = 'mayoreo' then public.catalog_tiers(p_business) end)::text)
$$;
revoke execute on function public.catalog_fingerprint(uuid, text) from public, anon, authenticated;
grant execute on function public.catalog_fingerprint(uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- PDF generado: tabla de control y bucket privado `catalogos` ({business_id}/{kind}.pdf)
-- ---------------------------------------------------------------------------
create table public.catalogs (
  business_id uuid not null references public.businesses (id) on delete cascade,
  kind text not null check (kind in ('menudeo', 'mayoreo')),
  fingerprint text not null,
  path text not null,
  products int not null check (products >= 0),
  generated_at timestamptz not null default now(),
  primary key (business_id, kind)
);
alter table public.catalogs enable row level security;
revoke all on public.catalogs from anon, authenticated;
grant select on public.catalogs to authenticated;
create policy "dueño o encargado lee catálogos" on public.catalogs for select to authenticated
  using (business_id = (select public.current_business_id()) and (select public.member_role()) in ('dueno', 'encargado'));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('catalogos', 'catalogos', false, 52428800, array['application/pdf'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
-- Escritura solo con service_role (se salta RLS): no hay políticas de insert/update/delete.
create policy "dueño o encargado lee catálogos pdf" on storage.objects
  for select to authenticated
  using (bucket_id = 'catalogos' and (select public.member_role()) in ('dueno', 'encargado')
         and (storage.foldername(name))[1] = (select public.current_business_id())::text);

-- ---------------------------------------------------------------------------
-- pg_cron + pg_net: cada 10 minutos avisa a la Edge Function catalogo-pdf (decide por huella qué regenerar).
-- La URL y el secreto viven en Vault (catalog_cron_url, catalog_cron_secret); nunca en esta migración (ver README).
-- ---------------------------------------------------------------------------
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

create function public.catalog_cron_tick() returns void
language plpgsql security definer set search_path = public as $$
declare v_url text; v_secret text;
begin
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'catalog_cron_url';
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'catalog_cron_secret';
  if v_url is null or v_secret is null then
    raise warning 'catalog_cron_tick: faltan los secretos catalog_cron_url / catalog_cron_secret en Vault';
    return;
  end if;
  perform net.http_post(url := v_url,
                        headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_secret),
                        body := '{"mode":"cron"}'::jsonb, timeout_milliseconds := 5000);
end;
$$;
revoke execute on function public.catalog_cron_tick() from public, anon, authenticated, service_role;

select cron.schedule('catalogo-pdf', '*/10 * * * *', 'select public.catalog_cron_tick()');

-- ---------------------------------------------------------------------------
-- Solicitudes del catálogo público: pendiente → aceptada → convertida | rechazada
-- items = [{productId, variantKey, qty, unitPrice, available: null | true | false}]. Es una foto: los precios los fija el servidor.
-- ---------------------------------------------------------------------------
create table public.catalog_requests (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  kind text not null check (kind in ('menudeo', 'mayoreo')),
  tracking_token text not null unique default public.new_token(),
  status text not null default 'pendiente' check (status in ('pendiente', 'aceptada', 'convertida', 'rechazada')),
  customer_name text not null check (length(trim(customer_name)) between 1 and 60),
  phone text not null check (phone ~ '^\d{10}$'),
  city text not null default '' check (length(city) <= 60),
  note text check (length(note) <= 300),
  items jsonb not null check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) between 1 and 50),
  pieces int not null check (pieces > 0),
  subtotal numeric(12, 2) not null check (subtotal >= 0),
  tier_id text,
  quote_id text references public.quotes (id),
  reject_reason text check (length(reject_reason) <= 300),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references public.profiles (id) on delete set null,
  check ((status = 'convertida') = (quote_id is not null))
);
create index catalog_requests_inbox_idx on public.catalog_requests (business_id, status, created_at desc);
create index catalog_requests_quote_idx on public.catalog_requests (quote_id);
create index catalog_requests_decided_by_idx on public.catalog_requests (decided_by);

alter table public.catalog_requests enable row level security;
revoke all on public.catalog_requests from anon, authenticated;
grant select on public.catalog_requests to authenticated;
create policy "dueño o encargado lee solicitudes" on public.catalog_requests for select to authenticated
  using (business_id = (select public.current_business_id()) and (select public.member_role()) in ('dueno', 'encargado'));

-- Campana en vivo (patrón de table_orders).
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'catalog_requests') then
    alter publication supabase_realtime add table public.catalog_requests;
  end if;
end $$;

-- Precios y nivel de unos renglones {variantKey, qty} con las reglas de src/lib/wholesale.ts (tierFor sin la regla de
-- distribuidor, que nunca aplica desde lo público; tierPrice). Interna: la usan place_catalog_request y confirm_catalog_request.
-- Devuelve {items: [{productId, variantKey, qty, unitPrice}], pieces, subtotal, tierId} (tierId null en menudeo).
create function public.catalog_price_lines(p_business uuid, p_kind text, p_lines jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_pieces numeric; v_tier jsonb; v_disc numeric := 0; v_items jsonb; v_subtotal numeric;
begin
  select coalesce(sum((x ->> 'qty')::numeric), 0) into v_pieces from jsonb_array_elements(p_lines) x;
  if p_kind = 'mayoreo' then
    -- Nivel de más piezas mínimas que el pedido alcanza; si no alcanza ninguno, el primero (como tierFor).
    select t into v_tier
      from public.settings s, jsonb_array_elements(coalesce(s.value -> 'tiers', '[]'::jsonb)) t
     where s.business_id = p_business and s.key = 'wholesale' and coalesce((s.value ->> 'enabled')::boolean, false)
     order by ((t ->> 'minPieces')::numeric <= v_pieces) desc,
              case when (t ->> 'minPieces')::numeric <= v_pieces then (t ->> 'minPieces')::numeric end desc nulls last,
              (t ->> 'minPieces')::numeric
     limit 1;
    if v_tier is null then raise exception 'El mayoreo no está disponible'; end if;
    v_disc := coalesce((v_tier ->> 'discount')::numeric, 0);
  end if;
  select jsonb_agg(jsonb_build_object('productId', pr.id, 'variantKey', x ->> 'variantKey', 'qty', (x ->> 'qty')::int,
           'unitPrice', case when v_disc > 0 then round(pr.price * (1 - v_disc) / 5) * 5 else pr.price end) order by n),
         sum((x ->> 'qty')::int * case when v_disc > 0 then round(pr.price * (1 - v_disc) / 5) * 5 else pr.price end)
    into v_items, v_subtotal
    from jsonb_array_elements(p_lines) with ordinality t (x, n)
    join lateral (select p.id, p.price from public.stock s join public.products p on p.id = s.product_id
                   where s.variant_key = x ->> 'variantKey' and s.business_id = p_business limit 1) pr on true;
  if v_items is null or jsonb_array_length(v_items) <> jsonb_array_length(p_lines) then raise exception 'Un producto ya no existe'; end if;
  return jsonb_build_object('items', v_items, 'pieces', v_pieces, 'subtotal', v_subtotal, 'tierId', v_tier ->> 'id');
end;
$$;
revoke execute on function public.catalog_price_lines(uuid, text, jsonb) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Lado público
-- ---------------------------------------------------------------------------
-- Catálogo de un negocio por su token. Token inválido, tipo inválido, negocio sin boutique/activo o mayoreo apagado:
-- el mismo error genérico (HTTP 404). Sin costos, cantidades ni descuentos.
create function public.public_catalog(p_token text, p_kind text) returns json
language plpgsql stable security definer set search_path = public as $$
declare v_b public.businesses; v_tiers jsonb; v_pr jsonb;
begin
  select b.* into v_b from public.businesses b cross join lateral public.membership(b) m
   where b.catalog_token = p_token and b.kind = 'boutique' and m.state in ('prueba', 'activa', 'gracia');
  if v_b.id is null or p_kind is null or p_kind not in ('menudeo', 'mayoreo') then raise exception 'Catálogo no disponible' using errcode = 'PT404'; end if;
  v_tiers := public.catalog_tiers(v_b.id);
  if p_kind = 'mayoreo' and v_tiers = '[]'::jsonb then raise exception 'Catálogo no disponible' using errcode = 'PT404'; end if;
  select value into v_pr from public.settings where business_id = v_b.id and key = 'profile';
  return json_build_object(
    'kind', p_kind,
    'business', json_build_object('name', v_b.name, 'logoUrl', v_pr ->> 'logoUrl', 'accentColor', v_pr ->> 'accentColor', 'whatsapp', v_pr ->> 'phone'),
    'tiers', case when p_kind = 'mayoreo' then v_tiers end,
    'items', public.catalog_items(v_b.id, p_kind));
end;
$$;
revoke execute on function public.public_catalog(text, text) from public, anon, authenticated;
grant execute on function public.public_catalog(text, text) to anon, authenticated;

-- Crea la solicitud recalculando todo en el servidor. Solo service_role (Edge Function catalogo-solicitud); p_key es la IP
-- que pone la función. Los errores de validación llevan errcode PT422 y el límite PT429. Los renglones son
-- [{variantKey, qty}] y nada más: cualquier otra llave (precio, nivel, tipo de cliente) se rechaza.
-- shortcut: los límites cuentan solo solicitudes creadas (un rechazo revierte su intento); los rechazos no escriben nada.
create function public.place_catalog_request(p_token text, p_kind text, p_name text, p_phone text, p_city text, p_note text, p_items jsonb, p_key text)
returns json
language plpgsql volatile security definer set search_path = public as $$
declare
  c_pending constant int := 200; -- solicitudes pendientes por negocio
  v_b public.businesses; v_cat jsonb; v_priced jsonb; v_req public.catalog_requests; it jsonb;
  v_name text := trim(coalesce(p_name, '')); v_city text := trim(coalesce(p_city, '')); v_note text := nullif(trim(coalesce(p_note, '')), '');
  v_phone text := regexp_replace(coalesce(p_phone, ''), '[\s().-]', '', 'g');
  v_ip text := 'catsol-ip:' || coalesce(nullif(p_key, ''), 'sin-ip'); v_tel text := 'catsol-tel:' || v_phone;
begin
  perform pg_advisory_xact_lock(hashtext('place_catalog_request:' || v_ip));
  delete from public.invite_attempts where at < now() - interval '1 hour';
  if (select count(*) from public.invite_attempts where key = v_ip and at > now() - interval '10 minutes') >= 10 then
    raise exception 'Demasiados intentos, espera unos minutos' using errcode = 'PT429';
  end if;
  if v_phone ~ '^\d{10}$' then
    perform pg_advisory_xact_lock(hashtext('place_catalog_request:' || v_tel));
    if (select count(*) from public.invite_attempts where key = v_tel and at > now() - interval '1 hour') >= 3 then
      raise exception 'Demasiadas solicitudes con este teléfono, espera un rato' using errcode = 'PT429';
    end if;
  end if;

  select b.* into v_b from public.businesses b cross join lateral public.membership(b) m
   where b.catalog_token = p_token and b.kind = 'boutique' and m.state in ('prueba', 'activa', 'gracia');
  if v_b.id is null or p_kind is null or p_kind not in ('menudeo', 'mayoreo')
     or (p_kind = 'mayoreo' and public.catalog_tiers(v_b.id) = '[]'::jsonb) then
    raise exception 'Catálogo no disponible' using errcode = 'PT422';
  end if;

  if length(v_name) not between 1 and 60 then raise exception 'Escribe tu nombre (máximo 60 letras)' using errcode = 'PT422'; end if;
  if v_phone !~ '^\d{10}$' then raise exception 'Escribe tu WhatsApp a 10 dígitos' using errcode = 'PT422'; end if;
  if length(v_city) > 60 then raise exception 'La ciudad es muy larga' using errcode = 'PT422'; end if;
  if length(v_note) > 300 then raise exception 'La nota es muy larga' using errcode = 'PT422'; end if;
  if (select count(*) from public.catalog_requests where business_id = v_b.id and status = 'pendiente') >= c_pending then
    raise exception 'Este catálogo no puede recibir más solicitudes por ahora' using errcode = 'PT422';
  end if;

  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 50 then
    raise exception 'Elige de 1 a 50 prendas' using errcode = 'PT422';
  end if;
  for it in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(it) is distinct from 'object'
       or exists (select 1 from jsonb_object_keys(it) k where k not in ('variantKey', 'qty'))
       or jsonb_typeof(it -> 'variantKey') is distinct from 'string' or length(it ->> 'variantKey') > 200
       or jsonb_typeof(it -> 'qty') is distinct from 'number' or (it ->> 'qty') !~ '^\d{1,3}$' or (it ->> 'qty')::int not between 1 and 999 then
      raise exception 'Solicitud inválida' using errcode = 'PT422';
    end if;
  end loop;
  if (select count(distinct x ->> 'variantKey') from jsonb_array_elements(p_items) x) < jsonb_array_length(p_items) then
    raise exception 'Prenda repetida en la solicitud' using errcode = 'PT422';
  end if;
  -- Cada variante debe seguir siendo publicable (activa, con foto y con piezas en el almacén).
  v_cat := public.catalog_items(v_b.id, p_kind);
  if (select count(distinct v ->> 'variantKey') from jsonb_array_elements(v_cat) p, jsonb_array_elements(p -> 'variants') v
       where v ->> 'variantKey' in (select x ->> 'variantKey' from jsonb_array_elements(p_items) x)) <> jsonb_array_length(p_items) then
    raise exception 'Una prenda ya no está disponible' using errcode = 'PT422';
  end if;

  v_priced := public.catalog_price_lines(v_b.id, p_kind, p_items);
  insert into public.catalog_requests (business_id, kind, customer_name, phone, city, note, items, pieces, subtotal, tier_id)
  values (v_b.id, p_kind, v_name, v_phone, v_city, v_note,
          (select jsonb_agg(x || jsonb_build_object('available', null) order by n) from jsonb_array_elements(v_priced -> 'items') with ordinality t (x, n)),
          (v_priced ->> 'pieces')::int, (v_priced ->> 'subtotal')::numeric, v_priced ->> 'tierId')
  returning * into v_req;
  insert into public.invite_attempts (key) values (v_ip), (v_tel);
  return json_build_object('trackingToken', v_req.tracking_token, 'status', v_req.status, 'kind', v_req.kind,
                           'pieces', v_req.pieces, 'subtotal', v_req.subtotal, 'tierId', v_req.tier_id);
end;
$$;
revoke execute on function public.place_catalog_request(text, text, text, text, text, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.place_catalog_request(text, text, text, text, text, text, jsonb, text) to service_role;

-- Seguimiento de una solicitud por su token (no se puede adivinar); null si no existe. Solo estado, renglones con su
-- disponibilidad, folio y total de la cotización si ya existe, y nombre y WhatsApp del negocio.
create function public.catalog_request_status(p_tracking text) returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'status', r.status, 'kind', r.kind, 'customerName', r.customer_name, 'pieces', r.pieces, 'subtotal', r.subtotal,
    'createdAt', r.created_at,
    'rejectReason', case when r.status = 'rechazada' then r.reject_reason end,
    'items', (select coalesce(json_agg(json_build_object(
                'name', p.name, 'color', split_part(x ->> 'variantKey', '|', 2), 'size', split_part(x ->> 'variantKey', '|', 3),
                'qty', (x ->> 'qty')::int, 'unitPrice', (x ->> 'unitPrice')::numeric, 'available', x -> 'available') order by n), '[]'::json)
                from jsonb_array_elements(r.items) with ordinality t (x, n)
                left join public.products p on p.id = x ->> 'productId'),
    'quote', case when q.id is not null then json_build_object('folio', q.folio, 'total', q.total) end,
    'business', json_build_object('name', b.name, 'whatsapp', pr.value ->> 'phone'))
    from public.catalog_requests r
    join public.businesses b on b.id = r.business_id
    left join public.quotes q on q.id = r.quote_id
    left join public.settings pr on pr.business_id = b.id and pr.key = 'profile'
   where r.tracking_token = p_tracking
$$;
revoke execute on function public.catalog_request_status(text) from public, anon, authenticated;
grant execute on function public.catalog_request_status(text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Bandeja (dueño o encargado). Cada paso bloquea la fila y exige el estado de origen.
-- ---------------------------------------------------------------------------
create function public.accept_catalog_request(p_id uuid) returns public.catalog_requests
language plpgsql security definer set search_path = public as $$
declare v public.catalog_requests;
begin
  perform public.assert_member();
  if not public.can_move_stock() then raise exception 'Solo el dueño o el encargado atienden las solicitudes'; end if;
  select * into v from public.catalog_requests where id = p_id and business_id = public.current_business_id() for update;
  if v.id is null then raise exception 'Solicitud no encontrada'; end if;
  if v.status <> 'pendiente' then raise exception 'La solicitud ya no está pendiente'; end if;
  update public.catalog_requests set status = 'aceptada', decided_at = now(), decided_by = auth.uid() where id = p_id returning * into v;
  return v;
end;
$$;
revoke execute on function public.accept_catalog_request(uuid) from public, anon, authenticated;
grant execute on function public.accept_catalog_request(uuid) to authenticated;

create function public.reject_catalog_request(p_id uuid, p_reason text) returns public.catalog_requests
language plpgsql security definer set search_path = public as $$
declare v public.catalog_requests; v_reason text := nullif(trim(coalesce(p_reason, '')), '');
begin
  perform public.assert_member();
  if not public.can_move_stock() then raise exception 'Solo el dueño o el encargado atienden las solicitudes'; end if;
  if length(v_reason) > 300 then raise exception 'El motivo es muy largo'; end if;
  select * into v from public.catalog_requests where id = p_id and business_id = public.current_business_id() for update;
  if v.id is null then raise exception 'Solicitud no encontrada'; end if;
  if v.status not in ('pendiente', 'aceptada') then raise exception 'La solicitud ya no se puede rechazar'; end if;
  update public.catalog_requests set status = 'rechazada', reject_reason = v_reason, decided_at = now(), decided_by = auth.uid()
   where id = p_id returning * into v;
  return v;
end;
$$;
revoke execute on function public.reject_catalog_request(uuid, text) from public, anon, authenticated;
grant execute on function public.reject_catalog_request(uuid, text) to authenticated;

-- p_available = [{variantKey, available: boolean}], uno por cada renglón de la solicitud y al menos uno disponible.
-- Reprecia las piezas disponibles con los precios y niveles vigentes (el nivel puede bajar si faltan prendas), crea o liga
-- al cliente por los últimos 10 dígitos del teléfono (nuevo = menudeo) y crea la cotización con save_quote (borrador, gasta folio).
create function public.confirm_catalog_request(p_id uuid, p_available jsonb) returns public.catalog_requests
language plpgsql security definer set search_path = public as $$
declare
  v public.catalog_requests; v_business uuid := public.current_business_id();
  v_lines jsonb; v_priced jsonb; v_all jsonb; v_quote_items jsonb; v_ws jsonb; v_customer text; v_quote public.quotes;
  v_sub numeric; v_flat numeric; v_free numeric; v_ship numeric := 0; v_deposit numeric := 0; v_days int; a jsonb;
begin
  perform public.assert_member();
  if not public.can_move_stock() then raise exception 'Solo el dueño o el encargado atienden las solicitudes'; end if;
  select * into v from public.catalog_requests where id = p_id and business_id = v_business for update;
  if v.id is null then raise exception 'Solicitud no encontrada'; end if;
  if v.status <> 'aceptada' then raise exception 'Primero acepta la solicitud'; end if;

  if jsonb_typeof(p_available) is distinct from 'array' or jsonb_array_length(p_available) <> jsonb_array_length(v.items) then
    raise exception 'Indica la disponibilidad de cada prenda';
  end if;
  for a in select value from jsonb_array_elements(p_available) loop
    if jsonb_typeof(a) is distinct from 'object' or exists (select 1 from jsonb_object_keys(a) k where k not in ('variantKey', 'available'))
       or jsonb_typeof(a -> 'available') is distinct from 'boolean'
       or not exists (select 1 from jsonb_array_elements(v.items) i where i ->> 'variantKey' = a ->> 'variantKey') then
      raise exception 'Disponibilidad inválida';
    end if;
  end loop;
  if (select count(distinct x ->> 'variantKey') from jsonb_array_elements(p_available) x) <> jsonb_array_length(v.items) then
    raise exception 'Indica la disponibilidad de cada prenda';
  end if;

  select jsonb_agg(jsonb_build_object('variantKey', i ->> 'variantKey', 'qty', (i ->> 'qty')::int) order by n) into v_lines
    from jsonb_array_elements(v.items) with ordinality t (i, n)
   where exists (select 1 from jsonb_array_elements(p_available) a2 where a2 ->> 'variantKey' = i ->> 'variantKey' and (a2 ->> 'available')::boolean);
  if v_lines is null then raise exception 'Marca al menos una prenda como disponible'; end if;
  v_priced := public.catalog_price_lines(v_business, v.kind, v_lines);
  v_sub := (v_priced ->> 'subtotal')::numeric;

  -- Renglones de la solicitud con su disponibilidad; los disponibles toman el precio vigente.
  select jsonb_agg(case when av.ok then i || jsonb_build_object('available', true, 'unitPrice', (pp.pl ->> 'unitPrice')::numeric)
                        else i || jsonb_build_object('available', false) end order by n) into v_all
    from jsonb_array_elements(v.items) with ordinality t (i, n)
    cross join lateral (select (a2 ->> 'available')::boolean as ok from jsonb_array_elements(p_available) a2 where a2 ->> 'variantKey' = i ->> 'variantKey') av
    left join lateral (select p2 as pl from jsonb_array_elements(v_priced -> 'items') p2 where p2 ->> 'variantKey' = i ->> 'variantKey') pp on true;

  select jsonb_agg(jsonb_build_object('productId', pl ->> 'productId', 'variantKey', pl ->> 'variantKey', 'name', pr.name,
           'color', split_part(pl ->> 'variantKey', '|', 2), 'size', split_part(pl ->> 'variantKey', '|', 3), 'qty', (pl ->> 'qty')::int,
           'unitPrice', (pl ->> 'unitPrice')::numeric, 'listPrice', pr.price) order by n) into v_quote_items
    from jsonb_array_elements(v_priced -> 'items') with ordinality t (pl, n)
    join public.products pr on pr.id = pl ->> 'productId' and pr.business_id = v_business;

  select id into v_customer from public.customers
   where business_id = v_business and right(regexp_replace(phone, '\D', '', 'g'), 10) = v.phone order by since limit 1;
  if v_customer is null then
    insert into public.customers (business_id, name, phone, city, type) values (v_business, v.customer_name, v.phone, v.city, 'menudeo')
    returning id into v_customer;
  end if;

  select value into v_ws from public.settings where business_id = v_business and key = 'wholesale';
  v_days := coalesce(nullif((v_ws ->> 'validityDays')::int, 0), 7);
  if v.kind = 'mayoreo' then
    v_flat := coalesce((v_ws ->> 'flatShipping')::numeric, 0);
    v_free := coalesce((v_ws ->> 'freeShippingFrom')::numeric, 0);
    -- Mismo cálculo que shippingFor en src/lib/wholesale.ts
    v_ship := case when v_sub = 0 or v_flat = 0 or (v_free > 0 and v_sub >= v_free) then 0 else v_flat end;
    v_deposit := coalesce((v_ws ->> 'depositPct')::numeric, 0);
  end if;

  v_quote := public.save_quote(jsonb_build_object(
    'customerId', v_customer, 'customerName', v.customer_name, 'items', v_quote_items, 'tierId', coalesce(v_priced ->> 'tierId', ''),
    'shipping', v_ship, 'depositPct', v_deposit, 'status', 'borrador', 'validUntil', to_jsonb(now() + make_interval(days => v_days)),
    'notes', case when v.note is null then 'Solicitud del catálogo público' else 'Solicitud del catálogo público: ' || v.note end));

  update public.catalog_requests
     set status = 'convertida', quote_id = v_quote.id, items = v_all, pieces = (v_priced ->> 'pieces')::int, subtotal = v_sub,
         tier_id = v_priced ->> 'tierId', decided_at = now(), decided_by = auth.uid()
   where id = p_id returning * into v;
  return v;
end;
$$;
revoke execute on function public.confirm_catalog_request(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.confirm_catalog_request(uuid, jsonb) to authenticated;

commit;


-- -----------------------------------------------------------------------------
-- 20261207000100_mapa_y_llamadas.sql
-- -----------------------------------------------------------------------------
begin;

-- Restaurante · plano del salón y llamadas al mesero.
-- · dining_tables guarda dónde va cada mesa en el plano de su área (centro, en un lienzo de 1000 × 700 unidades) y su forma.
--   null = sin colocar: la app la acomoda sola hasta que el dueño la mueve. Solo el dueño de un restaurante la cambia (RLS vigente).
-- · table_calls: el comensal llama al mesero desde el menú de su mesa, con o sin motivo (sin motivo = llamada general).
--   Una sola llamada abierta por mesa; tras ser atendido, 30 s de espera para volver a llamar: un QR no llena la pantalla de avisos.
-- · El comensal anónimo solo entra por call_waiter / table_call (anon), con el token del QR, igual que table_menu.
--   Dueño y mesero leen las llamadas de su negocio (en vivo) y las cierran con attend_table_call.
-- Requiere 20261103000200_mesas_rls.sql (is_restaurant_owner) y 20261103000101_auditoria_pendientes.sql
-- (desde ahí toda función nueva nace sin EXECUTE para anon/authenticated: cada una lleva su grant explícito).

-- ---------------------------------------------------------------------------
-- Plano
-- ---------------------------------------------------------------------------
alter table public.dining_tables
  add column pos_x smallint check (pos_x between 0 and 1000),
  add column pos_y smallint check (pos_y between 0 and 700),
  add column shape text not null default 'cuadrada' check (shape in ('cuadrada', 'redonda', 'horizontal', 'vertical')),
  add constraint dining_tables_pos_pair check ((pos_x is null) = (pos_y is null));

-- Se suman a las columnas que el dueño ya podía escribir (qr_token sigue fuera).
grant insert (pos_x, pos_y, shape), update (pos_x, pos_y, shape) on public.dining_tables to authenticated;

-- ---------------------------------------------------------------------------
-- Llamadas al mesero
-- ---------------------------------------------------------------------------
create table public.table_calls (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  table_id uuid not null,
  reason text check (reason in ('pedir', 'duda', 'pago')),
  note text check (length(note) between 1 and 100),
  created_at timestamptz not null default now(),
  attended_at timestamptz,
  -- null con attended_at puesto: la cerró la base porque nadie la atendió (ver call_waiter).
  attended_by uuid references auth.users (id) on delete set null,
  foreign key (table_id, business_id) references public.dining_tables (id, business_id) on delete cascade
);
create unique index table_calls_open_uq on public.table_calls (table_id) where attended_at is null;
create index table_calls_business_idx on public.table_calls (business_id, created_at desc);

alter table public.table_calls enable row level security;
revoke all on public.table_calls from anon, authenticated;
grant select on public.table_calls to authenticated;
-- Solo se escribe por RPC (security definer). member_role() ya exige que el cobro deje entrar al negocio.
create policy "dueño y mesero leen llamadas" on public.table_calls for select to authenticated
  using (business_id = (select public.current_business_id()) and (select public.member_role()) in ('dueno', 'mesero'));

-- Llamadas en vivo para el personal (patrón postgres_changes, como table_orders).
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'table_calls') then
    alter publication supabase_realtime add table public.table_calls;
  end if;
end;
$$;

-- El comensal llama al mesero. Mismas condiciones que table_menu: mesa activa de un restaurante cuyo cobro lo deja operar.
-- Si la mesa ya tiene una llamada abierta no se crea otra: se queda la primera (su hora es la que cuenta) y solo se
-- completa el motivo o la nota si faltaban. Una llamada abierta de más de 2 horas se da por olvidada: se cierra sola
-- (attended_by null) y la nueva entra con su propia hora. Errores: PT422 (HTTP 422) datos; PT429 (HTTP 429) espera.
create function public.call_waiter(p_token text, p_reason text default null, p_note text default null) returns json
language plpgsql volatile security definer set search_path = public as $$
declare
  c_wait constant interval := interval '30 seconds';
  c_stale constant interval := interval '2 hours';
  v_tbl public.dining_tables;
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
  v_note text := nullif(left(trim(coalesce(p_note, '')), 100), '');
  v_call public.table_calls;
begin
  -- El candado de la mesa ordena dos llamadas simultáneas desde el mismo QR.
  select t.* into v_tbl
    from public.dining_tables t
    join public.businesses b on b.id = t.business_id
    cross join lateral public.membership(b) m
   where t.qr_token = p_token and t.active and b.kind = 'restaurante' and m.state in ('prueba', 'activa', 'gracia')
   for update of t;
  if v_tbl.id is null then raise exception 'Mesa no disponible' using errcode = 'PT422'; end if;
  if v_reason is not null and v_reason not in ('pedir', 'duda', 'pago') then
    raise exception 'Motivo no válido' using errcode = 'PT422';
  end if;

  update public.table_calls set attended_at = now()
   where table_id = v_tbl.id and attended_at is null and created_at < now() - c_stale;

  select * into v_call from public.table_calls where table_id = v_tbl.id and attended_at is null;
  if v_call.id is not null then
    update public.table_calls set reason = coalesce(reason, v_reason), note = coalesce(note, v_note)
     where id = v_call.id returning * into v_call;
  else
    if exists (select 1 from public.table_calls
                where table_id = v_tbl.id and attended_by is not null and attended_at > now() - c_wait) then
      raise exception 'Tu mesero acaba de atenderte; espera unos segundos para volver a llamar' using errcode = 'PT429';
    end if;
    insert into public.table_calls (business_id, table_id, reason, note)
    values (v_tbl.business_id, v_tbl.id, v_reason, v_note) returning * into v_call;
  end if;
  return json_build_object('createdAt', v_call.created_at, 'reason', v_call.reason, 'note', v_call.note);
end;
$$;
revoke execute on function public.call_waiter(text, text, text) from public, anon, authenticated;
grant execute on function public.call_waiter(text, text, text) to anon, authenticated;

-- Llamada abierta de la mesa del QR, para que el comensal vea "tu mesero ya fue avisado"; null si no hay.
create function public.table_call(p_token text) returns json
language sql stable security definer set search_path = public as $$
  select json_build_object('createdAt', c.created_at, 'reason', c.reason, 'note', c.note)
    from public.dining_tables t
    join public.table_calls c on c.table_id = t.id and c.attended_at is null
   where t.qr_token = p_token and t.active
$$;
revoke execute on function public.table_call(text) from public, anon, authenticated;
grant execute on function public.table_call(text) to anon, authenticated;

-- El mesero (o el dueño) marca la llamada como atendida. Si otro ya la atendió no es error: se devuelve como quedó.
create function public.attend_table_call(p_id uuid) returns public.table_calls
language plpgsql security definer set search_path = public as $$
declare v_role public.app_role := public.member_role(); c public.table_calls;
begin
  if v_role is null or v_role not in ('dueno', 'mesero') then raise exception 'No autorizado'; end if;
  update public.table_calls set attended_at = now(), attended_by = auth.uid()
   where id = p_id and business_id = public.current_business_id() and attended_at is null
  returning * into c;
  if c.id is null then
    select * into c from public.table_calls where id = p_id and business_id = public.current_business_id();
    if c.id is null then raise exception 'Llamada no encontrada'; end if;
  end if;
  return c;
end;
$$;
revoke execute on function public.attend_table_call(uuid) from public, anon, authenticated;
grant execute on function public.attend_table_call(uuid) to authenticated;

commit;


-- -----------------------------------------------------------------------------
-- 20261208000100_catalogo_cron_membresia.sql
-- -----------------------------------------------------------------------------
begin;

-- El cron de catalogo-pdf elige las boutiques con public.membership() en vez de copiar la regla en TypeScript:
-- si la regla cambia (p. ej. los días de gracia), el cron la sigue sin tocar la Edge Function.
-- Solo la llama la Edge Function con service_role; anon y authenticated no la ejecutan.

create function public.catalog_cron_businesses()
returns table (id uuid, name text, catalog_token text)
language sql stable security definer set search_path = public as $$
  select b.id, b.name, b.catalog_token
    from public.businesses b cross join lateral public.membership(b) m
   where b.kind = 'boutique' and m.state in ('prueba', 'activa', 'gracia')
   order by b.id
$$;
revoke execute on function public.catalog_cron_businesses() from public, anon, authenticated;
grant execute on function public.catalog_cron_businesses() to service_role;

commit;


-- -----------------------------------------------------------------------------
-- 20261208000200_indice_llamadas.sql
-- -----------------------------------------------------------------------------
begin;

-- Restaurante · índice de table_calls por mesa.
-- call_waiter revisa la espera de 30 s con llamadas ya atendidas (table_id + attended_at), y borrar una mesa borra sus
-- llamadas en cascada: sin este índice ambas recorren la tabla completa de todos los restaurantes.
-- Va aparte porque 20261207000100_mapa_y_llamadas.sql ya estaba aplicada en la nube; `if not exists` cubre una base
-- que la haya aplicado con una copia que ya traía el índice.
create index if not exists table_calls_table_idx on public.table_calls (table_id, attended_at desc);

commit;


-- -----------------------------------------------------------------------------
-- 20261209000100_fotos_platillos_y_carta.sql
-- -----------------------------------------------------------------------------
begin;

-- Fotos de platillos en su propio bucket y carta pública del restaurante (solo lectura, sin mesa).
-- Solo agrega: bucket `platillos`, sus políticas y public_menu(). La app nueva llama a public_menu: aplica esto antes de desplegarla.
-- Reversa: drop function public.public_menu(text); drop de las 4 políticas "… fotos de platillos"; borrar el bucket ya vacío.

-- ---------------------------------------------------------------------------
-- Bucket público `platillos`, ruta {business_id}/{id}.jpg. El navegador ya la achica a JPEG de 1600 px.
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('platillos', 'platillos', true, 2097152, array['image/jpeg'])
on conflict (id) do update
  set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- Borrar necesita lectura (igual que en `logos`); solo el dueño del restaurante toca su carpeta.
create policy "dueño de restaurante lee fotos de platillos" on storage.objects
  for select to authenticated
  using (bucket_id = 'platillos' and (select public.is_restaurant_owner())
         and (storage.foldername(name))[1] = (select public.current_business_id())::text);
create policy "dueño de restaurante sube fotos de platillos" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'platillos' and (select public.is_restaurant_owner())
              and (storage.foldername(name))[1] = (select public.current_business_id())::text);
create policy "dueño de restaurante reemplaza fotos de platillos" on storage.objects
  for update to authenticated
  using (bucket_id = 'platillos' and (select public.is_restaurant_owner())
         and (storage.foldername(name))[1] = (select public.current_business_id())::text)
  with check (bucket_id = 'platillos' and (select public.is_restaurant_owner())
              and (storage.foldername(name))[1] = (select public.current_business_id())::text);
create policy "dueño de restaurante borra fotos de platillos" on storage.objects
  for delete to authenticated
  using (bucket_id = 'platillos' and (select public.is_restaurant_owner())
         and (storage.foldername(name))[1] = (select public.current_business_id())::text);

-- ---------------------------------------------------------------------------
-- Carta pública /carta/<catalog_token>: lo mismo que table_menu sin mesa ni pago (no se pide desde aquí).
-- Los restaurantes no usaban catalog_token; regenerate_catalog_token() ya deja al dueño cambiarlo.
-- null si el token no existe, es de una boutique o el restaurante no opera.
-- ---------------------------------------------------------------------------
create function public.public_menu(p_token text) returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'business', json_build_object('name', b.name, 'logoUrl', pr.value ->> 'logoUrl', 'accentColor', pr.value ->> 'accentColor',
                                  'welcome', nullif(left(cf.value ->> 'welcome', 200), '')),
    'categories', coalesce((
      select json_agg(json_build_object('id', c.id, 'name', c.name, 'items', coalesce((
          select json_agg(json_build_object('id', i.id, 'name', i.name, 'description', i.description, 'price', i.price,
                                            'photo', i.photo, 'modifiers', i.modifiers) order by i.sort, i.name)
            from public.menu_items i where i.category_id = c.id and i.available), '[]'::json)) order by c.sort, c.name)
        from public.menu_categories c where c.business_id = b.id), '[]'::json))
    from public.businesses b
    cross join lateral public.membership(b) m
    left join public.settings cf on cf.business_id = b.id and cf.key = 'restaurant'
    left join public.settings pr on pr.business_id = b.id and pr.key = 'profile'
   where b.catalog_token = p_token and b.kind = 'restaurante' and m.state in ('prueba', 'activa', 'gracia')
$$;
revoke execute on function public.public_menu(text) from public, anon, authenticated;
grant execute on function public.public_menu(text) to anon, authenticated;

commit;


-- -----------------------------------------------------------------------------
-- 20261209000200_diseno_menu.sql
-- -----------------------------------------------------------------------------
begin;

-- Diseño del menú: portada y paleta de 4 colores en settings.restaurant.design, y orden manual de categorías y platillos.
-- Solo agrega: menu_design() y set_menu_order(); table_menu, public_menu y table_order_status suman la llave `design`
-- (y table_order_status, `logoUrl`) y la bienvenida sube a 300 caracteres. Las apps viejas ignoran las llaves nuevas.
-- Reversa: drop function public.set_menu_order(text, uuid[]); volver a crear los 3 cuerpos anteriores
-- (20261102000300, 20261209000100 y 20261102000200) y después drop function public.menu_design(jsonb).

-- ---------------------------------------------------------------------------
-- Saneo del diseño: la app pinta estos valores en CSS, así que solo pasan URL https y hex #rrggbb; lo demás sale null.
-- Interna: solo la llaman las funciones security definer de abajo.
-- ---------------------------------------------------------------------------
create function public.menu_design(p jsonb) returns json
language sql immutable set search_path = public as $$
  select json_build_object(
    'cover', case when p #>> '{design,cover}' ~ '^https://\S+$' and length(p #>> '{design,cover}') <= 500
                  then p #>> '{design,cover}' end,
    'palette', case when p #>> '{design,palette,background}' ~ '^#[0-9a-fA-F]{6}$'
                     and p #>> '{design,palette,card}' ~ '^#[0-9a-fA-F]{6}$'
                     and p #>> '{design,palette,text}' ~ '^#[0-9a-fA-F]{6}$'
                     and p #>> '{design,palette,accent}' ~ '^#[0-9a-fA-F]{6}$'
                    then json_build_object('background', p #>> '{design,palette,background}',
                                           'card', p #>> '{design,palette,card}',
                                           'text', p #>> '{design,palette,text}',
                                           'accent', p #>> '{design,palette,accent}') end)
$$;
revoke execute on function public.menu_design(jsonb) from public, anon, authenticated;

-- Menú de la mesa: mismo cuerpo de 20261102000300 con `design` y bienvenida de hasta 300 caracteres.
create or replace function public.table_menu(p_token text) returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'business', json_build_object('name', b.name, 'logoUrl', pr.value ->> 'logoUrl', 'accentColor', pr.value ->> 'accentColor',
                                  'welcome', nullif(left(cf.value ->> 'welcome', 300), '')),
    'design', public.menu_design(cf.value),
    'table', json_build_object('name', t.name, 'area', t.area),
    'cardAtTable', coalesce((cf.value ->> 'cardAtTable')::boolean, false),
    'methods', coalesce(cf.value -> 'methods', '["efectivo"]'::jsonb),
    'categories', coalesce((
      select json_agg(json_build_object('id', c.id, 'name', c.name, 'items', coalesce((
          select json_agg(json_build_object('id', i.id, 'name', i.name, 'description', i.description, 'price', i.price,
                                            'photo', i.photo, 'modifiers', i.modifiers) order by i.sort, i.name)
            from public.menu_items i where i.category_id = c.id and i.available), '[]'::json)) order by c.sort, c.name)
        from public.menu_categories c where c.business_id = b.id), '[]'::json))
    from public.dining_tables t
    join public.businesses b on b.id = t.business_id
    cross join lateral public.membership(b) m
    left join public.settings cf on cf.business_id = b.id and cf.key = 'restaurant'
    left join public.settings pr on pr.business_id = b.id and pr.key = 'profile'
   where t.qr_token = p_token and t.active and b.kind = 'restaurante' and m.state in ('prueba', 'activa', 'gracia')
$$;

-- Carta pública: mismo cuerpo de 20261209000100 con `design` y bienvenida de hasta 300 caracteres.
create or replace function public.public_menu(p_token text) returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'business', json_build_object('name', b.name, 'logoUrl', pr.value ->> 'logoUrl', 'accentColor', pr.value ->> 'accentColor',
                                  'welcome', nullif(left(cf.value ->> 'welcome', 300), '')),
    'design', public.menu_design(cf.value),
    'categories', coalesce((
      select json_agg(json_build_object('id', c.id, 'name', c.name, 'items', coalesce((
          select json_agg(json_build_object('id', i.id, 'name', i.name, 'description', i.description, 'price', i.price,
                                            'photo', i.photo, 'modifiers', i.modifiers) order by i.sort, i.name)
            from public.menu_items i where i.category_id = c.id and i.available), '[]'::json)) order by c.sort, c.name)
        from public.menu_categories c where c.business_id = b.id), '[]'::json))
    from public.businesses b
    cross join lateral public.membership(b) m
    left join public.settings cf on cf.business_id = b.id and cf.key = 'restaurant'
    left join public.settings pr on pr.business_id = b.id and pr.key = 'profile'
   where b.catalog_token = p_token and b.kind = 'restaurante' and m.state in ('prueba', 'activa', 'gracia')
$$;

-- Seguimiento del pedido: mismo cuerpo de 20261102000200 con logo y `design`, para que la pantalla lleve la marca.
create or replace function public.table_order_status(p_tracking text) returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'folio', o.folio, 'status', o.status, 'customerName', o.customer_name, 'items', o.items, 'note', o.note,
    'total', o.total, 'paymentMethod', o.payment_method, 'cardAtTable', o.card_at_table,
    'transferNotified', o.transfer_notice_at is not null, 'table', t.name, 'business', b.name,
    'logoUrl', pr.value ->> 'logoUrl', 'design', public.menu_design(cf.value),
    'transfer', case when o.payment_method = 'transferencia' then cf.value -> 'transfer' end,
    'createdAt', o.created_at, 'paidAt', o.paid_at, 'preparingAt', o.preparing_at, 'readyAt', o.ready_at,
    'deliveredAt', o.delivered_at, 'cancelledAt', o.cancelled_at)
    from public.table_orders o
    join public.dining_tables t on t.id = o.table_id
    join public.businesses b on b.id = o.business_id
    left join public.settings cf on cf.business_id = b.id and cf.key = 'restaurant'
    left join public.settings pr on pr.business_id = b.id and pr.key = 'profile'
   where o.tracking_token = p_tracking
$$;

-- ---------------------------------------------------------------------------
-- Orden manual: sort = posición en p_ids. Todos los ids deben ser del negocio activo; si falta uno, nada cambia.
-- ---------------------------------------------------------------------------
create function public.set_menu_order(p_kind text, p_ids uuid[]) returns void
language plpgsql security definer set search_path = public as $$
declare v_n int;
begin
  perform public.assert_member();
  if not public.is_restaurant_owner() then
    raise exception 'Solo el dueño acomoda el menú' using errcode = 'PT403';
  end if;
  if p_kind = 'categorias' then
    update public.menu_categories t set sort = o.n from unnest(p_ids) with ordinality o(id, n)
     where t.id = o.id and t.business_id = public.current_business_id();
  elsif p_kind = 'platillos' then
    update public.menu_items t set sort = o.n from unnest(p_ids) with ordinality o(id, n)
     where t.id = o.id and t.business_id = public.current_business_id();
  else
    raise exception 'Tipo de orden no válido' using errcode = 'PT422';
  end if;
  get diagnostics v_n = row_count;
  -- Un id ajeno o repetido no cuenta: el error revierte todo el update.
  if v_n <> coalesce(array_length(p_ids, 1), 0) then
    raise exception 'Hay elementos que no son de este negocio' using errcode = 'PT404';
  end if;
end;
$$;
revoke execute on function public.set_menu_order(text, uuid[]) from public, anon, authenticated;
grant execute on function public.set_menu_order(text, uuid[]) to authenticated;

commit;
