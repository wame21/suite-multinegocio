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
