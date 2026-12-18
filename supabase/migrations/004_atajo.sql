-- Atajo de Siri: cada miembro puede crear una clave personal para apuntar por voz sin abrir la app.
-- Solo se guarda el hash de la clave; la clave se enseña una vez en Perfil.
create table if not exists public.atajo_claves (
  hash text primary key,
  usuario uuid not null,
  email text not null,
  creado timestamptz not null default now(),
  ultimo_uso timestamptz
);
alter table public.atajo_claves enable row level security; -- sin policies: solo la función con service_role

-- Crea (o rehace) la clave del atajo del usuario actual y la devuelve una sola vez
create or replace function public.crear_clave_atajo() returns text
language plpgsql security definer set search_path = public as $$
declare k text;
begin
  if not public.es_miembro() then raise exception 'no autorizado'; end if;
  k := 'gd_' || encode(extensions.gen_random_bytes(24), 'hex');
  delete from public.atajo_claves where usuario = auth.uid();
  insert into public.atajo_claves(hash, usuario, email)
    values (encode(extensions.digest(k, 'sha256'), 'hex'), auth.uid(), lower(auth.jwt()->>'email'));
  return k;
end $$;
revoke all on function public.crear_clave_atajo() from public, anon;
grant execute on function public.crear_clave_atajo() to authenticated;

-- Para saber en Perfil si ya hay una clave creada (sin enseñarla)
create or replace function public.estado_atajo() returns table (creado timestamptz, ultimo_uso timestamptz)
language sql stable security definer set search_path = public as $$
  select creado, ultimo_uso from public.atajo_claves where usuario = auth.uid() and public.es_miembro();
$$;
revoke all on function public.estado_atajo() from public, anon;
grant execute on function public.estado_atajo() to authenticated;

-- Desactivar la clave (si se pierde el móvil, por ejemplo)
create or replace function public.borrar_clave_atajo() returns void
language sql security definer set search_path = public as $$
  delete from public.atajo_claves where usuario = auth.uid();
$$;
revoke all on function public.borrar_clave_atajo() from public, anon;
grant execute on function public.borrar_clave_atajo() to authenticated;
