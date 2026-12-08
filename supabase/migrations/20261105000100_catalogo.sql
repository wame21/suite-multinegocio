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
