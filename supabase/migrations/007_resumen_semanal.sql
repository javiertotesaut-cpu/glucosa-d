-- Resumen de la semana: lo escribe la función libre-sync el domingo por la tarde (hora de Madrid) y lo envía como aviso.
-- La app lo enseña en Historial. Una fila por semana (fecha del domingo).
create table if not exists public.resumenes (
  semana date primary key,
  creado timestamptz not null default now(),
  titulo text,
  texto text,
  datos jsonb not null default '{}'::jsonb
);
alter table public.resumenes enable row level security;
create policy resumenes_r on public.resumenes for select to authenticated using (public.es_miembro());
