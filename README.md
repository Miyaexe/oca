# 機材リスト(Supabase + GitHub + Vercel)

公開用サイトで機材を管理し、開発用サイトでコード変更のデバッグをします。

```
 公開用サイト(equipment-list-prod)  ──▶ equipment_prod(本番データ)  ┐
   閲覧: 誰でも / 登録・編集・削除: 管理者ログイン後                    ├ Supabase
 開発用サイト(equipment-list-dev)   ──▶ equipment_dev(デバッグ用データ)┘ 写真置き場は共用
   閲覧も編集もパスワード必須(コード変更の動作確認用)
```

- 同じコード(GitHub の1リポジトリ)を **Vercel の2プロジェクト**にデプロイし、環境変数 `APP_MODE`(`prod` / `dev`)でどちらのデータを使うかが決まります。
- **開発用の操作は公開用のデータに影響しません**(テーブルが別)。開発用サイトの「公開用サイトに反映する」ボタンで、開発用のデータを公開用へ**丸ごと反映**できます(差分を確認してから実行。直前の1回分は「直前の反映を取り消す」で戻せます。公開用にだけある機材・公開用で行った変更は上書きされます)。
- 編集系の API は**サーバー側でパスワードを確認**します(画面のボタンを隠しているだけではありません)。
- `APP_MODE` が未設定・書き間違いのときは、本番データを使う `prod` として動きます。
- 開発用と公開用は同じ写真置き場を使うので、片方の機材を消しても、もう片方がまだ使っている写真は消しません。

## 使い方
- **公開用サイト**: 誰でも見られます。右上の「管理者ログイン」でパスワードを入れると、「機材を調整」(編集・並べ替え・削除)「＋ 新規機材を登録」が出ます(ログインはそのタブを閉じるまで)。
- **開発用サイト**: 開くとすぐパスワードを求められます。黄色い帯が目印で、デバッグ用データにだけ反映されます。コードを変えたら、まず開発用で確認 → 問題なければ `main` へ push(両方に自動デプロイ)。

## セットアップ(初回だけ)

### 1. Supabase
1. [Supabase](https://supabase.com) でプロジェクトを作る。
2. **SQL Editor** で `supabase/migrations/` の `0001` → `0002` → `0003` → `0004` → `0005` を順に実行(テーブル・関数・写真用バケット `equipment-photos`)。
3. **Project Settings → API Keys** で `Project URL` と秘密キー(`sb_secret_…` / `service_role`。**サーバー専用・公開しない**)を控える。

### 2. GitHub
```bash
git init -b main && git add . && git commit -m "機材リスト 初回"
git remote add origin https://github.com/<あなたのID>/<リポジトリ名>.git
git push -u origin main
```

### 3. Vercel(同じリポジトリから2プロジェクト)
**Add New → Project** を2回行い、同じリポジトリを選ぶ(Framework は Other)。環境変数:

| | 開発用 | 公開用 |
|---|---|---|
| `APP_MODE` | `dev` | `prod` |
| `SUPABASE_URL` | ○ | ○ |
| `SUPABASE_SERVICE_ROLE_KEY` | ○ | ○ |
| `ADMIN_PASSWORD` | ○ | ○(管理者ログイン用。開発用と別でも可) |
| `PROD_URL` | ○(任意。開発用の帯に公開用へのリンクを出す) | 不要 |

## 今までのデータを移す(スプレッドシート → 写真つき)
スプレッドシートと Google ドライブは GAS からしか読めないため、今までの GAS プロジェクトで一度だけ `scripts/migrate-from-gas.gs` を実行します(手順はファイル冒頭のコメント)。移行先は `equipment_dev`(デバッグ用)です。**公開用(`equipment_prod`)に入れる場合は、確認後に SQL Editor で次を実行してください**:
```sql
insert into equipment_prod (id, position, category, name, maker, tags, stock, spec, image_path, permanent, created_at)
select id, position, category, name, maker, tags, stock, spec, image_path, permanent, created_at from equipment_dev;
select setval(pg_get_serial_sequence('equipment_prod','position'), (select max(position)+1 from equipment_prod), false);
```
写真なしでよければ CSV 取り込み `npm run import-csv -- 在庫.csv` も使えます(こちらも `equipment_dev` へ)。

## 試す(Supabase なし)
```bash
npm install
npm run demo   # 開発用 http://localhost:3000 / 公開用 http://localhost:3001 (管理者パスワード: demo)
npm test       # API のテスト
```
デモのデータはメモリ上だけで、止めると消えます。

## 補足
- 写真は登録時に長辺1200pxのJPEGに縮小されます(送信上限は約3MB)。
- 管理者パスワードは1つを共有します(ユーザーごとの権限管理はありません)。
- 在庫調整などは「画面を開いたときの値」と違っていたら止まります(他の人の変更を上書きしないため)。その場合は再読み込みしてください。
- 機材の**編集**機能(登録済みの詳細を書き換える画面)は、ご依頼により含めていません。

## このリポジトリのデプロイ先
- 公開用: Vercel `equipment-list-prod`(`APP_MODE=prod`)/ 開発用: Vercel `equipment-list-dev`(`APP_MODE=dev`)
- Supabase プロジェクト `equipment-list`(ap-northeast-1)
- `main` に push すると両方が自動でデプロイされます。

## 公開の履歴(バージョン)
開発用の「公開用サイトに反映する」で**バージョン名(必須)とメモ**を入力すると、変更内容の詳細とその時点の公開用データが `publish_history` / `publish_history_items` に残ります。「公開履歴」から、各版の変更内容の確認・プレビュー(`/?preview=<履歴ID>`、読み取り専用)・ロールバック(データのみ。画面・コードは戻りません)ができます。履歴の版が使っている写真は、機材を削除しても消しません。

## 管理者ページ(`/admin`)
機材の表(カテゴリー・メーカー・製品名・数量+任意の発注日・納品日・一次保管場所・正式保管場所)。発注日〜正式保管場所は入力すると自動保存され、テーブル `equipment_admin_dev` / `equipment_admin_prod`(0009)に入ります。開発用と公開用で別データで、「公開用サイトに反映する」では反映されません(機材の id が同じなら、公開用側の入力は反映で消えません)。

### 履歴と画面・コード
履歴の各版には、反映時の Git コミット(`code_sha` / `code_message`)も記録されます。ロールバック時に「画面・コードもこの版に戻す」を選ぶと、開発用サイトが Vercel API でそのコミットを公開用プロジェクトに再デプロイします。これには開発用の環境変数 `VERCEL_API_TOKEN`(Vercel のアクセストークン。サーバー専用)と `DEPLOY_TEAM_ID` / `DEPLOY_PROJECT_ID` / `DEPLOY_GIT_ORG` / `DEPLOY_GIT_REPO` が必要です。トークン未設定のときはデータだけが戻ります。
