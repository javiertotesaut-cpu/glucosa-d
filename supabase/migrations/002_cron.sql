create extension if not exists pg_cron;
create extension if not exists pg_net;
create table if not exists public.cron_secreto (id int primary key default 1 check (id = 1), valor text not null);
alter table public.cron_secreto enable row level security;
insert into public.cron_secreto(id, valor) values (1, encode(extensions.gen_random_bytes(24), 'hex')) on conflict (id) do nothing;
select cron.schedule('libre-sync', '*/5 * * * *', $$
  select net.http_post(
    url := 'https://jiviaiigpysdusvxqzsu.supabase.co/functions/v1/libre-sync',
    headers := jsonb_build_object('Content-Type','application/json','x-cron-secret',(select valor from public.cron_secreto where id = 1)),
    body := '{}'::jsonb, timeout_milliseconds := 20000);
$$);
