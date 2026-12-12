#!/bin/bash
# 公開用の Vercel プロジェクトの「Ignored Build Step」用(開発用では使わない)。
#   終了コード 1 = ビルドする / 0 = ビルドしない
# 公開用は、次のどちらかのときだけ再デプロイする:
#   ・開発用の「公開用サイトに反映する」ボタンから依頼があった(publish_meta.deploy_requested_at が直近3分以内)
#   ・コミットメッセージに [release] が入っている(手動の緊急用)
# 判定できない(通信失敗など)ときは、ビルドしない側に倒す
case "$VERCEL_GIT_COMMIT_MESSAGE" in *"[release]"*) exit 1;; esac
[ -n "$SUPABASE_URL" ] && [ -n "$SUPABASE_SERVICE_ROLE_KEY" ] || exit 0
T=$(date -u -d '3 minutes ago' +%Y-%m-%dT%H:%M:%SZ)
R=$(curl -sf --max-time 15 "$SUPABASE_URL/rest/v1/publish_meta?id=eq.1&deploy_requested_at=gt.$T&select=id" -H "apikey: $SUPABASE_SERVICE_ROLE_KEY") || exit 0
case "$R" in *'"id"'*) exit 1;; esac
exit 0
