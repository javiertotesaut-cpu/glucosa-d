create or replace function public.invitar(p_email text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.es_miembro() then raise exception 'no autorizado'; end if;
  if p_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'email no válido'; end if;
  insert into public.invitados(email) values (lower(trim(p_email))) on conflict do nothing;
end $$;
revoke all on function public.invitar(text) from public, anon;
grant execute on function public.invitar(text) to authenticated;
create or replace function public.lista_invitados() returns setof text
language sql stable security definer set search_path = public as $$
  select email from public.invitados where public.es_miembro() order by email;
$$;
revoke all on function public.lista_invitados() from public, anon;
grant execute on function public.lista_invitados() to authenticated;
