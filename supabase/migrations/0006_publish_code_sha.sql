-- 開発用→公開用への反映で、画面・コードも反映した最後のコミットを記録する
alter table public.publish_meta add column if not exists code_sha text;
