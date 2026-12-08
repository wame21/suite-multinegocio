-- Pruebas de supabase/migrations/20261207000100_mapa_y_llamadas.sql (plano del salón y llamadas al mesero).
-- Todo dentro de BEGIN … ROLLBACK: no deja datos. Dentro de la transacción now() no avanza: los "segundos de espera"
-- se simulan moviendo attended_at / created_at al pasado.
-- Uso: docker exec -i supabase_db_clotinghluiggi psql -U postgres -v ON_ERROR_STOP=0 < scripts/mapa-y-llamadas.sql
-- Cada caso imprime PASS/FAIL (y el error recibido); al final, el resumen. Sesión simulada con set local role + request.jwt.claims.
\pset tuples_only on
\pset format unaligned
\pset footer off

begin;

-- ---------------------------------------------------------------------------
-- Ayudantes (se borran con el ROLLBACK). Invoker: corren con el rol de la sesión simulada.
-- ---------------------------------------------------------------------------
create function public.zz_cuenta(p_ok boolean) returns void language sql as $$
  select set_config('zz.' || case when p_ok then 'pass' else 'fail' end,
    (coalesce(nullif(current_setting('zz.' || case when p_ok then 'pass' else 'fail' end, true), ''), '0')::int + 1)::text, true)
$$;
-- Ejecuta p_sql; sin p_expect espera éxito, con p_expect espera un error que lo contenga.
create function public.zz_t(p_label text, p_sql text, p_expect text default null) returns text language plpgsql as $$
declare v_err text; v_ok boolean;
begin
  begin
    execute p_sql;
  exception when others then v_err := sqlerrm;
  end;
  v_ok := case when p_expect is null then v_err is null else coalesce(v_err ilike '%' || p_expect || '%', false) end;
  perform public.zz_cuenta(v_ok);
  return case when v_ok then 'PASS ' else 'FAIL ' end || p_label || coalesce(' → ' || v_err, '');
end $$;
create function public.zz_ok(p_label text, p_cond boolean) returns text language plpgsql as $$
begin
  perform public.zz_cuenta(coalesce(p_cond, false));
  return case when coalesce(p_cond, false) then 'PASS ' else 'FAIL ' end || p_label;
end $$;
create function public.zz_como(p_uid uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true)
$$;
-- Ejecuta un update/delete y comprueba cuántas filas afectó (RLS filtra sin error).
create function public.zz_n(p_label text, p_sql text, p_expect int) returns text language plpgsql as $$
declare n int;
begin
  execute p_sql;
  get diagnostics n = row_count;
  perform public.zz_cuenta(n = p_expect);
  return case when n = p_expect then 'PASS ' else 'FAIL ' end || p_label || ' (filas: ' || n || ')';
end $$;
grant execute on function public.zz_cuenta(boolean), public.zz_t(text, text, text), public.zz_ok(text, boolean), public.zz_como(uuid),
  public.zz_n(text, text, int)
  to authenticated, anon;

\echo == Fixture
-- dueño R1 y su personal (mesero, cajero), dueño R2 (otro restaurante)
insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('00000000-0000-4000-a000-000000000a01', 'zz-dueno-r1@prueba.local', '{"name":"ZZ Dueño R1"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-a000-000000000a02', 'zz-mesero@prueba.local', '{"name":"ZZ Mesero"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-a000-000000000a03', 'zz-cajero@prueba.local', '{"name":"ZZ Cajero"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-a000-000000000a05', 'zz-dueno-r2@prueba.local', '{"name":"ZZ Dueño R2"}', 'authenticated', 'authenticated');

set local role authenticated;
select public.zz_como('00000000-0000-4000-a000-000000000a01');
select set_config('t.r1', public.create_business('ZZ Resto 1', 'restaurante')::text, true) is not null;
select public.set_active_business(current_setting('t.r1')::uuid);
select public.zz_como('00000000-0000-4000-a000-000000000a05');
select set_config('t.r2', public.create_business('ZZ Resto 2', 'restaurante')::text, true) is not null;
select public.set_active_business(current_setting('t.r2')::uuid);
reset role;

update public.businesses set approved_at = now() where id in (current_setting('t.r1')::uuid, current_setting('t.r2')::uuid);
insert into public.business_members (user_id, business_id, role, branch) values
  ('00000000-0000-4000-a000-000000000a02', current_setting('t.r1')::uuid, 'mesero', null),
  ('00000000-0000-4000-a000-000000000a03', current_setting('t.r1')::uuid, 'cajero', null);
update public.profiles set active_business_id = current_setting('t.r1')::uuid
 where id in ('00000000-0000-4000-a000-000000000a02', '00000000-0000-4000-a000-000000000a03');
insert into public.dining_tables (id, business_id, name, area, active) values
  ('00000000-0000-4000-b000-000000000011', current_setting('t.r1')::uuid, 'ZZ Mesa 1', 'Salón', true),
  ('00000000-0000-4000-b000-000000000012', current_setting('t.r1')::uuid, 'ZZ Apagada', 'Salón', false),
  ('00000000-0000-4000-b000-000000000013', current_setting('t.r2')::uuid, 'ZZ Mesa R2', 'Salón', true);
select set_config('t.tok1', (select qr_token from public.dining_tables where id = '00000000-0000-4000-b000-000000000011'), true) is not null;
select set_config('t.tok_off', (select qr_token from public.dining_tables where id = '00000000-0000-4000-b000-000000000012'), true) is not null;
select set_config('t.tok_r2', (select qr_token from public.dining_tables where id = '00000000-0000-4000-b000-000000000013'), true) is not null;

\echo == Plano: solo el dueño acomoda
set local role authenticated;
select public.zz_como('00000000-0000-4000-a000-000000000a01');
select public.zz_ok('una mesa nueva nace sin colocar y cuadrada',
  (select pos_x is null and pos_y is null and shape = 'cuadrada' from public.dining_tables where id = '00000000-0000-4000-b000-000000000011'));
select public.zz_t('dueño R1 → mueve la mesa y cambia su forma',
  $q$update public.dining_tables set pos_x = 300, pos_y = 220, shape = 'redonda' where id = '00000000-0000-4000-b000-000000000011'$q$);
select public.zz_ok('la posición y la forma se guardaron',
  (select pos_x = 300 and pos_y = 220 and shape = 'redonda' from public.dining_tables where id = '00000000-0000-4000-b000-000000000011'));
select public.zz_t('dueño R1 → inserta una mesa ya colocada',
  $q$insert into public.dining_tables (name, area, pos_x, pos_y, shape) values ('ZZ Larga', 'Terraza', 500, 350, 'horizontal')$q$);
select public.zz_t('dueño R1 → forma desconocida', $q$update public.dining_tables set shape = 'triangular' where id = '00000000-0000-4000-b000-000000000011'$q$,
  'check constraint');
select public.zz_t('dueño R1 → x sin y', $q$update public.dining_tables set pos_y = null where id = '00000000-0000-4000-b000-000000000011'$q$,
  'check constraint');
select public.zz_t('dueño R1 → fuera del lienzo', $q$update public.dining_tables set pos_x = 1200 where id = '00000000-0000-4000-b000-000000000011'$q$,
  'check constraint');
select public.zz_t('dueño R1 → regresar la mesa a "sin colocar"',
  $q$update public.dining_tables set pos_x = null, pos_y = null where name = 'ZZ Larga'$q$);
select public.zz_como('00000000-0000-4000-a000-000000000a02');
select public.zz_n('mesero → mover una mesa no toca filas', $q$update public.dining_tables set pos_x = 10, pos_y = 10$q$, 0);
reset role;

\echo == Comensal (anon): llamar al mesero
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true) is not null;
select public.zz_t('anon → llamada general (sin motivo)', format($q$select public.call_waiter(%L)$q$, current_setting('t.tok1')));
select public.zz_ok('anon → la mesa ve su llamada abierta, sin motivo',
  (select c is not null and c ->> 'reason' is null and c ->> 'createdAt' is not null from public.table_call(current_setting('t.tok1')) c));
select public.zz_t('anon → volver a llamar con motivo y nota', format($q$select public.call_waiter(%L, 'pago', 'traigan la terminal')$q$, current_setting('t.tok1')));
select public.zz_ok('el segundo llamado completa el motivo de la misma llamada',
  (select c ->> 'reason' = 'pago' and c ->> 'note' = 'traigan la terminal' from public.table_call(current_setting('t.tok1')) c));
select public.zz_t('anon → motivo desconocido', format($q$select public.call_waiter(%L, 'propina')$q$, current_setting('t.tok1')), 'Motivo no válido');
select public.zz_t('anon → mesa desactivada', format($q$select public.call_waiter(%L)$q$, current_setting('t.tok_off')), 'Mesa no disponible');
select public.zz_t('anon → QR inventado', $q$select public.call_waiter('no-existe')$q$, 'Mesa no disponible');
select public.zz_ok('anon → table_call de un QR inventado es null', public.table_call('no-existe') is null);
select public.zz_t('anon → nota larga en R2', format($q$select public.call_waiter(%L, null, %L)$q$, current_setting('t.tok_r2'), repeat('a', 150)));
select public.zz_ok('la nota se corta a 100 caracteres', length(public.table_call(current_setting('t.tok_r2')) ->> 'note') = 100);
select public.zz_t('anon → leer table_calls directo', $q$select * from public.table_calls$q$, 'permission denied');
select public.zz_t('anon → atender una llamada', $q$select public.attend_table_call(gen_random_uuid())$q$, 'permission denied');
reset role;
select public.zz_ok('una sola llamada abierta por mesa',
  (select count(*) from public.table_calls where table_id = '00000000-0000-4000-b000-000000000011' and attended_at is null) = 1);

\echo == Personal: quién ve y quién atiende
set local role authenticated;
select public.zz_como('00000000-0000-4000-a000-000000000a02');
select public.zz_ok('mesero R1 ve la llamada de su mesa', (select count(*) from public.table_calls) = 1);
select set_config('t.call1', (select id::text from public.table_calls), true) is not null;
select public.zz_t('mesero → insert directo', format($q$insert into public.table_calls (business_id, table_id) values (%L, '00000000-0000-4000-b000-000000000011')$q$,
  current_setting('t.r1')), 'permission denied');
select public.zz_t('mesero → update directo', $q$update public.table_calls set attended_at = now()$q$, 'permission denied');
select public.zz_como('00000000-0000-4000-a000-000000000a03');
select public.zz_ok('cajero no ve llamadas', (select count(*) from public.table_calls) = 0);
select public.zz_t('cajero → atender', format($q$select public.attend_table_call(%L)$q$, current_setting('t.call1')), 'No autorizado');
select public.zz_como('00000000-0000-4000-a000-000000000a05');
select public.zz_ok('dueño R2 solo ve la llamada de su restaurante',
  (select array_agg(table_id::text) from public.table_calls) = '{00000000-0000-4000-b000-000000000013}');
select public.zz_t('dueño R2 → atender una llamada de R1', format($q$select public.attend_table_call(%L)$q$, current_setting('t.call1')), 'Llamada no encontrada');
select public.zz_como('00000000-0000-4000-a000-000000000a02');
select public.zz_t('mesero R1 → atender', format($q$select public.attend_table_call(%L)$q$, current_setting('t.call1')));
select public.zz_ok('la llamada quedó atendida por el mesero',
  (select attended_at is not null and attended_by = '00000000-0000-4000-a000-000000000a02' from public.table_calls where id = current_setting('t.call1')::uuid));
select public.zz_t('mesero R1 → atender otra vez no truena (otro mesero llegó primero)',
  format($q$select public.attend_table_call(%L)$q$, current_setting('t.call1')));
reset role;

\echo == Espera después de atender
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true) is not null;
select public.zz_ok('anon → ya no hay llamada abierta', public.table_call(current_setting('t.tok1')) is null);
select public.zz_t('anon → llamar justo después de ser atendido', format($q$select public.call_waiter(%L)$q$, current_setting('t.tok1')), 'espera');
reset role;
update public.table_calls set attended_at = now() - interval '1 minute' where id = current_setting('t.call1')::uuid;
set local role anon;
select public.zz_t('anon → pasado el minuto vuelve a poder llamar', format($q$select public.call_waiter(%L, 'duda')$q$, current_setting('t.tok1')));
reset role;

\echo == Llamada olvidada
-- Una llamada abierta de hace 3 horas no se recicla: se cierra sola y la nueva entra con su propia hora.
update public.table_calls set created_at = now() - interval '3 hours'
 where table_id = '00000000-0000-4000-b000-000000000011' and attended_at is null;
set local role anon;
select public.zz_t('anon → llamar con una llamada olvidada abierta', format($q$select public.call_waiter(%L, 'pedir')$q$, current_setting('t.tok1')));
reset role;
select public.zz_ok('la olvidada quedó cerrada sin mesero',
  (select count(*) from public.table_calls where table_id = '00000000-0000-4000-b000-000000000011'
     and created_at = now() - interval '3 hours' and attended_at is not null and attended_by is null) = 1);
select public.zz_ok('la nueva está abierta con la hora de ahora',
  (select created_at = now() and reason = 'pedir' from public.table_calls
    where table_id = '00000000-0000-4000-b000-000000000011' and attended_at is null));

\echo == Permisos y tiempo real
select public.zz_ok('call_waiter y table_call: anon sí',
  has_function_privilege('anon', 'public.call_waiter(text, text, text)', 'execute')
  and has_function_privilege('anon', 'public.table_call(text)', 'execute'));
select public.zz_ok('attend_table_call: authenticated sí, anon no',
  has_function_privilege('authenticated', 'public.attend_table_call(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.attend_table_call(uuid)', 'execute'));
select public.zz_ok('table_calls está en la publicación de tiempo real (si existe)',
  not exists (select 1 from pg_publication where pubname = 'supabase_realtime')
  or exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'table_calls'));

\echo == Resumen
select 'RESUMEN: ' || coalesce(nullif(current_setting('zz.pass', true), ''), '0') || ' PASS, '
                   || coalesce(nullif(current_setting('zz.fail', true), ''), '0') || ' FAIL';

rollback;
