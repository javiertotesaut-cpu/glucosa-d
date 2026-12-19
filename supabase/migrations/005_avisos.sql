-- Notificaciones (web push), registro de avisos enviados y freno del lector del Libre.

-- Móviles suscritos a las notificaciones
create table if not exists public.push_subs (
  endpoint text primary key,
  usuario uuid not null,
  email text not null,
  sub jsonb not null,
  solo_bajas boolean not null default false,
  creado timestamptz not null default now()
);
alter table public.push_subs enable row level security; -- sin policies: se gestiona con las funciones de abajo

create or replace function public.guardar_push(p_sub jsonb, p_solo_bajas boolean default false) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.es_miembro() then raise exception 'no autorizado'; end if;
  if coalesce(p_sub->>'endpoint','') !~ '^https://' then raise exception 'suscripción no válida'; end if;
  insert into public.push_subs(endpoint, usuario, email, sub, solo_bajas)
    values (p_sub->>'endpoint', auth.uid(), lower(auth.jwt()->>'email'), p_sub, p_solo_bajas)
  on conflict (endpoint) do update set usuario = excluded.usuario, email = excluded.email, sub = excluded.sub, solo_bajas = excluded.solo_bajas;
end $$;
revoke all on function public.guardar_push(jsonb, boolean) from public, anon;
grant execute on function public.guardar_push(jsonb, boolean) to authenticated;

create or replace function public.borrar_push(p_endpoint text) returns void
language sql security definer set search_path = public as $$
  delete from public.push_subs where endpoint = p_endpoint and usuario = auth.uid();
$$;
revoke all on function public.borrar_push(text) from public, anon;
grant execute on function public.borrar_push(text) to authenticated;

create or replace function public.estado_push(p_endpoint text) returns table (solo_bajas boolean)
language sql stable security definer set search_path = public as $$
  select solo_bajas from public.push_subs where endpoint = p_endpoint and usuario = auth.uid();
$$;
revoke all on function public.estado_push(text) from public, anon;
grant execute on function public.estado_push(text) to authenticated;

-- Último envío de cada tipo de aviso (para no repetir)
create table if not exists public.avisos_estado (
  tipo text primary key,
  ultimo timestamptz not null,
  texto text
);
alter table public.avisos_estado enable row level security;

-- Freno del lector del Libre: tras varios fallos de inicio de sesión espera antes de reintentar
alter table public.libre_estado add column if not exists fallos int not null default 0;
alter table public.libre_estado add column if not exists ultimo_intento timestamptz;
