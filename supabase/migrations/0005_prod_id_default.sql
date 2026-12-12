-- 公開用テーブルへ直接登録できるよう、id を自動採番にする(0003 の修正)
alter table public.equipment_prod alter column id set default gen_random_uuid();
