-- Claves de los avisos (VAPID) guardadas en la base de datos, solo legibles con service_role (sin policies).
-- Se usan si no están como secretos de la función. Los valores se insertan aparte, no van en el repositorio.
create table if not exists public.ajustes_privados (
  clave text primary key,
  valor text not null
);
alter table public.ajustes_privados enable row level security;
revoke all on table public.ajustes_privados from anon, authenticated;
