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
