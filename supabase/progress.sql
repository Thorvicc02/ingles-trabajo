-- Tabla de sincronización de Inglés de Trabajo (aplicada como migración en Supabase).
create table public.progress (
  user_id uuid primary key references auth.users (id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  rev bigint not null default 1,
  updated_at timestamptz not null default now(),
  constraint progress_data_is_object check (jsonb_typeof(data) = 'object'),
  constraint progress_data_size check (pg_column_size(data) < 1000000)
);
alter table public.progress enable row level security;
-- trigger progress_touch: sube rev y updated_at en cada escritura
-- políticas: cada usuario solo lee/escribe/borra su propia fila (user_id = auth.uid())
