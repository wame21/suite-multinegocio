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
