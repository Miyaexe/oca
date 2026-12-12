-- 開発用 → 公開用への反映(反映前の公開用データを1世代バックアップ。取り消し可能)
create table if not exists public.equipment_prod_backup (
  id          uuid primary key,
  position    bigint not null,
  category    text not null,
  name        text not null,
  maker       text not null default '',
  tags        text not null default '',
  stock       text not null default '',
  spec        text not null default '',
  image_path  text not null default '',
  permanent   boolean not null default false,
  created_at  timestamptz not null default now()
);
create table if not exists public.publish_meta (
  id           int primary key check (id = 1),
  published_at timestamptz,
  backup_at    timestamptz
);
insert into public.publish_meta (id) values (1) on conflict (id) do nothing;
alter table public.equipment_prod_backup enable row level security;
alter table public.publish_meta           enable row level security;

create or replace function public.publish_equipment()
returns integer
language plpgsql
set search_path = public
as $$
declare n integer;
begin
  delete from public.equipment_prod_backup where true;
  insert into public.equipment_prod_backup (id, position, category, name, maker, tags, stock, spec, image_path, permanent, created_at)
    select id, position, category, name, maker, tags, stock, spec, image_path, permanent, created_at from public.equipment_prod;
  delete from public.equipment_prod where true;
  insert into public.equipment_prod (id, position, category, name, maker, tags, stock, spec, image_path, permanent, created_at)
    select id, position, category, name, maker, tags, stock, spec, image_path, permanent, created_at from public.equipment_dev;
  get diagnostics n = row_count;
  perform setval(pg_get_serial_sequence('public.equipment_prod', 'position'), coalesce((select max(position) from public.equipment_prod), 0) + 1, false);
  update public.publish_meta set published_at = now(), backup_at = now() where id = 1;
  return n;
end $$;

create or replace function public.restore_equipment()
returns integer
language plpgsql
set search_path = public
as $$
declare n integer;
begin
  if (select backup_at from public.publish_meta where id = 1) is null then raise exception 'no_backup'; end if;
  delete from public.equipment_prod where true;
  insert into public.equipment_prod (id, position, category, name, maker, tags, stock, spec, image_path, permanent, created_at)
    select id, position, category, name, maker, tags, stock, spec, image_path, permanent, created_at from public.equipment_prod_backup;
  get diagnostics n = row_count;
  perform setval(pg_get_serial_sequence('public.equipment_prod', 'position'), coalesce((select max(position) from public.equipment_prod), 0) + 1, false);
  delete from public.equipment_prod_backup where true;
  update public.publish_meta set backup_at = null where id = 1;
  return n;
end $$;

revoke all on function public.publish_equipment() from public, anon, authenticated;
revoke all on function public.restore_equipment() from public, anon, authenticated;
grant execute on function public.publish_equipment() to service_role;
grant execute on function public.restore_equipment() to service_role;
