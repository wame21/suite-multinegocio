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
