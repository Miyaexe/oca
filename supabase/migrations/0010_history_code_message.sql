-- 履歴に、その版の画面・コード(Git のコミット)の説明も残す(コミット番号は code_sha)
alter table public.publish_history add column if not exists code_message text not null default '';
