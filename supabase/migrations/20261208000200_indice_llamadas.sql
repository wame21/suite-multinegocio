-- Restaurante · índice de table_calls por mesa.
-- call_waiter revisa la espera de 30 s con llamadas ya atendidas (table_id + attended_at), y borrar una mesa borra sus
-- llamadas en cascada: sin este índice ambas recorren la tabla completa de todos los restaurantes.
-- Va aparte porque 20261207000100_mapa_y_llamadas.sql ya estaba aplicada en la nube; `if not exists` cubre una base
-- que la haya aplicado con una copia que ya traía el índice.
create index if not exists table_calls_table_idx on public.table_calls (table_id, attended_at desc);
