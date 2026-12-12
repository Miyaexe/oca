-- 「公開用サイトに反映する」で画面・コードの再デプロイを依頼した時刻。
-- 公開用の Vercel プロジェクトは、依頼から数分以内のビルドだけを実行する(それ以外の push では再デプロイしない)
alter table public.publish_meta add column if not exists deploy_requested_at timestamptz;
