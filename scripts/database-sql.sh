#!/bin/sh
# Regenera supabase/DATABASE.sql juntando todas las migraciones en orden. Uso: pnpm db:sql
set -e
cd "$(dirname "$0")/.."
out=supabase/DATABASE.sql
{
  cat <<'EOF'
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
EOF
  for f in supabase/migrations/*.sql; do
    printf '\n\n-- -----------------------------------------------------------------------------\n-- %s\n-- -----------------------------------------------------------------------------\nbegin;\n\n' "$(basename "$f")"
    cat "$f"
    printf '\ncommit;\n'
  done
} > "$out"
echo "$out: $(grep -c '^begin;$' "$out") migraciones"
