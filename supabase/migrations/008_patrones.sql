-- Patrones: lo que se repite en bajadas y subidas. Lo escribe la función libre-sync (cada 3 horas) y avisa cuando hay uno nuevo.
-- La app lo enseña en Historial → Patrones.
create table if not exists public.patrones (
  clave text primary key,          -- p. ej. bajada-ejercicio-tarde
  tipo text not null,              -- bajada | subida
  titulo text not null,
  texto text not null,
  dias jsonb not null default '[]'::jsonb,
  veces int,
  de int,
  fuerza int not null default 0,
  activo boolean not null default true,   -- false: ya no se repite en las últimas semanas
  oculto boolean not null default false,  -- "Ya lo sé": no vuelve a avisar
  primera timestamptz not null default now(),
  ultima timestamptz,
  actualizado timestamptz not null default now(),
  desactivado timestamptz,
  avisado timestamptz
);
alter table public.patrones enable row level security;
create policy patrones_r on public.patrones for select to authenticated using (public.es_miembro());

-- "Ya lo sé" / "Volver a avisar" desde la app
create or replace function public.ocultar_patron(p_clave text, p_oculto boolean default true) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.es_miembro() then raise exception 'no autorizado'; end if;
  update public.patrones set oculto = p_oculto where clave = p_clave;
end $$;
revoke all on function public.ocultar_patron(text, boolean) from public, anon;
grant execute on function public.ocultar_patron(text, boolean) to authenticated;
