-- Glucosa D: esquema inicial
-- Quién puede usar la app: emails autorizados (se rellenan a mano, no en el repo)
create table if not exists public.invitados (email text primary key);
alter table public.invitados enable row level security; -- sin policies: nadie lo lee desde la app

create or replace function public.es_miembro() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.invitados where lower(email) = lower(coalesce(auth.jwt()->>'email','')));
$$;
revoke all on function public.es_miembro() from public, anon;
grant execute on function public.es_miembro() to authenticated;

-- Registro del día a día (comidas, insulina, glucosa manual, actividad, notas)
create table if not exists public.eventos (
  id text primary key,
  t timestamptz not null,
  tipo text not null,
  datos jsonb not null default '{}'::jsonb,
  autor uuid default auth.uid(),
  creado timestamptz not null default now()
);
create index if not exists eventos_t on public.eventos (t desc);

-- Perfil (ratios, rutina): una sola fila
create table if not exists public.perfil (
  id int primary key default 1 check (id = 1),
  datos jsonb not null default '{}'::jsonb,
  actualizado timestamptz not null default now()
);

-- Lecturas del sensor que llegan de LibreLinkUp
create table if not exists public.lecturas (
  t timestamptz primary key,
  v int not null,
  tr smallint
);

-- Estado del lector del Libre (token y último resultado). Solo lo escribe la función con service_role.
create table if not exists public.libre_estado (
  id int primary key default 1 check (id = 1),
  host text, token text, expira timestamptz, cuenta_hash text, paciente text,
  ultimo_ok timestamptz, ultimo_error text, actualizado timestamptz default now()
);

alter table public.eventos enable row level security;
alter table public.perfil enable row level security;
alter table public.lecturas enable row level security;
alter table public.libre_estado enable row level security;

create policy eventos_rw on public.eventos for all to authenticated using (public.es_miembro()) with check (public.es_miembro());
create policy perfil_rw on public.perfil for all to authenticated using (public.es_miembro()) with check (public.es_miembro());
create policy lecturas_r on public.lecturas for select to authenticated using (public.es_miembro());

-- La app solo ve el estado, nunca el token
create or replace function public.libre_resumen()
returns table (ultimo_ok timestamptz, ultimo_error text, actualizado timestamptz)
language sql stable security definer set search_path = public as $$
  select ultimo_ok, ultimo_error, actualizado from public.libre_estado where id = 1 and public.es_miembro();
$$;
revoke all on function public.libre_resumen() from public, anon;
grant execute on function public.libre_resumen() to authenticated;
