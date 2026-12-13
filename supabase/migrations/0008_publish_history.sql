-- 公開用サイトへの反映の履歴(バージョン名・メモ・変更内容・その時点の公開用データ)と、履歴からのロールバック
create table if not exists public.publish_history (
  id           uuid primary key default gen_random_uuid(),
  version      text not null,
  note         text not null default '',
  kind         text not null default 'publish' check (kind in ('publish', 'rollback')),
  published_at timestamptz not null default now(),
  count        integer not null default 0,
  changes      jsonb not null default '{}'::jsonb,
  code_sha     text
);
create table if not exists public.publish_history_items (
  history_id uuid not null references public.publish_history(id) on delete cascade,
  id         uuid not null,
  position   bigint not null,
  category   text not null,
  name       text not null,
  maker      text not null default '',
  tags       text not null default '',
  stock      text not null default '',
  spec       text not null default '',
  image_path text not null default '',
  permanent  boolean not null default false,
  primary key (history_id, id)
);
create index if not exists publish_history_items_image_idx on public.publish_history_items (image_path);
create index if not exists publish_history_at_idx on public.publish_history (published_at desc);
alter table public.publish_history       enable row level security;
alter table public.publish_history_items enable row level security;

drop function if exists public.publish_equipment();

-- 開発用の内容で公開用を入れ替える(直前の公開用データは1世代バックアップ)+ 履歴とその時点のデータを保存
create or replace function public.publish_equipment(p_version text, p_note text, p_changes jsonb, p_code_sha text)
returns jsonb
language plpgsql
set search_path = public
as $$
declare n integer; h uuid;
begin
  delete from public.equipment_prod_backup where true;
  insert into public.equipment_prod_backup (id, position, category, name, maker, tags, stock, spec, image_path, permanent, created_at)
    select id, position, category, name, maker, tags, stock, spec, image_path, permanent, created_at from public.equipment_prod;
  delete from public.equipment_prod where true;
  insert into public.equipment_prod (id, position, category, name, maker, tags, stock, spec, image_path, permanent, created_at)
    select id, position, category, name, maker, tags, stock, spec, image_path, permanent, created_at from public.equipment_dev;
  get diagnostics n = row_count;
  perform setval(pg_get_serial_sequence('public.equipment_prod', 'position'), coalesce((select max(position) from public.equipment_prod), 0) + 1, false);
  insert into public.publish_history (version, note, kind, count, changes, code_sha)
    values (p_version, coalesce(p_note, ''), 'publish', n, coalesce(p_changes, '{}'::jsonb), p_code_sha) returning id into h;
  insert into public.publish_history_items (history_id, id, position, category, name, maker, tags, stock, spec, image_path, permanent)
    select h, id, position, category, name, maker, tags, stock, spec, image_path, permanent from public.equipment_prod;
  update public.publish_meta set published_at = now(), backup_at = now() where id = 1;
  return jsonb_build_object('count', n, 'history_id', h);
end $$;

-- 履歴のある版の内容に公開用を戻す(戻す前の公開用データは1世代バックアップ。ロールバックも履歴に残す)
create or replace function public.rollback_to_version(p_history uuid, p_changes jsonb)
returns jsonb
language plpgsql
set search_path = public
as $$
declare n integer; h uuid; v text;
begin
  select version into v from public.publish_history where id = p_history;
  if v is null then raise exception 'not_found'; end if;
  delete from public.equipment_prod_backup where true;
  insert into public.equipment_prod_backup (id, position, category, name, maker, tags, stock, spec, image_path, permanent, created_at)
    select id, position, category, name, maker, tags, stock, spec, image_path, permanent, created_at from public.equipment_prod;
  delete from public.equipment_prod where true;
  insert into public.equipment_prod (id, position, category, name, maker, tags, stock, spec, image_path, permanent)
    select id, position, category, name, maker, tags, stock, spec, image_path, permanent
    from public.publish_history_items where history_id = p_history order by position;
  get diagnostics n = row_count;
  perform setval(pg_get_serial_sequence('public.equipment_prod', 'position'), coalesce((select max(position) from public.equipment_prod), 0) + 1, false);
  insert into public.publish_history (version, note, kind, count, changes)
    values (v || ' に戻した', '', 'rollback', n, coalesce(p_changes, '{}'::jsonb)) returning id into h;
  insert into public.publish_history_items (history_id, id, position, category, name, maker, tags, stock, spec, image_path, permanent)
    select h, id, position, category, name, maker, tags, stock, spec, image_path, permanent from public.equipment_prod;
  update public.publish_meta set published_at = now(), backup_at = now() where id = 1;
  return jsonb_build_object('count', n, 'history_id', h, 'version', v);
end $$;

revoke all on function public.publish_equipment(text, text, jsonb, text) from public, anon, authenticated;
revoke all on function public.rollback_to_version(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.publish_equipment(text, text, jsonb, text) to service_role;
grant execute on function public.rollback_to_version(uuid, jsonb) to service_role;
