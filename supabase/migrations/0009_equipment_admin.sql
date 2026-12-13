-- 管理者ページ: 機材ごとの発注日・納品日・保管場所(任意入力)。開発用・公開用で別テーブル。
-- 公開用の機材は「反映」で入れ替わるため、機材テーブルへの外部キーは付けない(機材の id が同じなら情報は残る)
create table if not exists public.equipment_admin_dev (
  equipment_id   uuid primary key,
  ordered_on     date,
  delivered_on   date,
  temp_location  text not null default '',
  final_location text not null default '',
  updated_at     timestamptz not null default now()
);
create table if not exists public.equipment_admin_prod (like public.equipment_admin_dev including all);
alter table public.equipment_admin_dev  enable row level security;
alter table public.equipment_admin_prod enable row level security;
