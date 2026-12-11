# 機材リスト(Supabase + GitHub + Vercel)

開発用サイトで編集・プレビューし、**「公開する」ボタン**で公開用サイトに反映します。

```
        編集            「公開する」
 あなた ─────▶ 開発用サイト ───────────▶ 公開用サイト(閲覧のみ)
              (パスワード付き)               (誰でも見られる)
                   │                              │
                   └──────── Supabase ────────────┘
                     equipment_dev → equipment_prod(1トランザクションで丸ごと入れ替え)
                     写真は Storage の公開バケット equipment-photos を共用
```

- 同じコード(GitHubの1リポジトリ)を **Vercelの2プロジェクト**にデプロイし、環境変数 `APP_MODE` で `dev` / `prod` を切り替えます。
- 公開用サイトは **サーバー側で編集APIを拒否**します(画面のボタンを隠しているだけではありません)。
- `APP_MODE` が未設定・書き間違いのときは、安全側の「公開用(閲覧のみ)」で動きます。
- 公開すると、どちらのサイトからも使われなくなった古い写真が自動で整理されます(登録から1時間以内の写真は残します)。

## セットアップ(初回だけ・約15分)

### 1. Supabase
1. [Supabase](https://supabase.com) で新しいプロジェクトを作る(リージョンは Tokyo 推奨)。
2. 左メニュー **SQL Editor** → `supabase/migrations/0001_init.sql` の中身を貼り付けて **Run**。
   (テーブル・公開/並べ替え用の関数・写真用バケット `equipment-photos` が作られます)
3. **Project Settings → API** で次の2つを控える。
   - `Project URL` → `SUPABASE_URL`
   - `service_role` キー → `SUPABASE_SERVICE_ROLE_KEY` (**サーバー専用。公開しない・Gitに入れない**)

### 2. GitHub
```bash
cd equipment-list
git init -b main
git add . && git commit -m "機材リスト 初回"
# GitHub で空のリポジトリ(Private 推奨)を作ってから
git remote add origin https://github.com/<あなたのID>/equipment-list.git
git push -u origin main
```
`.env` は `.gitignore` 済みです。キーをコミットしないでください。

### 3. Vercel(同じリポジトリから2つのプロジェクト)
Vercel で **Add New → Project** を2回行い、同じ GitHub リポジトリを選びます。Framework Preset は **Other**、Build Command / Output は空のままで構いません(`vercel.json` に設定済み)。

| | 開発用 | 公開用 |
|---|---|---|
| プロジェクト名の例 | `equipment-list-dev` | `equipment-list-prod` |
| `APP_MODE` | `dev` | `prod` |
| `SUPABASE_URL` | ○ | ○ |
| `SUPABASE_SERVICE_ROLE_KEY` | ○ | ○ |
| `ADMIN_PASSWORD` | ○(長めのパスワード) | 不要 |
| `PROD_URL` | ○(公開用のURL。任意) | 不要 |

環境変数は **Settings → Environment Variables** で、Production に設定してデプロイし直します。
開発用サイトは他の人に見せない場合、Vercel の **Deployment Protection**(Vercel Authentication)も併用すると、パスワード画面の前にもう1枚鍵がかかります。

### 4. 今までのデータを移す(写真も一緒に)
スプレッドシートと Google ドライブは GAS からしか読めないため、**今までの GAS プロジェクトで一度だけ**スクリプトを実行します。
手順は `scripts/migrate-from-gas.gs` の冒頭コメントのとおりです(ファイルを追加 → スクリプト プロパティに `SUPABASE_URL` と秘密キーを設定 → `migrateToSupabase` を実行)。

- 文字データ(カテゴリー・製品名・メーカー・タグ・在庫数・仕様・常設)と、ドライブの写真を、シートの順番のまま**開発用**に移します。
- 5MBを超える写真や、読み込めない写真は、機材データだけ移して写真は飛ばします(実行ログに一覧が出ます)。
- 二重登録を防ぐため、開発用にすでにデータがあると止まります。途中で時間切れになっても、もう一度実行すると続きから再開します。
- 移行後に開発用サイトで確認し、**「公開する」**で公開用に反映します。終わったらスクリプト プロパティの秘密キーを削除してください。
- 写真なしでよければ、CSV から取り込む `npm run import-csv -- 在庫.csv` も使えます。

## 使い方
- 開発用サイトを開いてパスワードでログイン。上部の黄色い帯が「開発用」の目印です。
- 登録・在庫調整・並べ替え・削除は、すべて**開発用だけ**に反映されます。
- 帯に「未公開の変更: 追加2件 / 変更1件 …」と出ます。**「公開する」→確認**で公開用サイトに反映(数十秒以内)。
- 公開用サイトは閲覧専用で、編集ボタンも登録ページもありません。

## 試す(Supabase なし)
```bash
npm install
npm run demo   # 開発用 http://localhost:3000(パスワード demo)/ 公開用 http://localhost:3001
npm test       # API のテスト
```
デモのデータはメモリ上だけで、止めると消えます。

## 補足・制限
- 写真は登録時に長辺1200pxのJPEGに縮小されます(1枚あたりの送信上限は約3MB)。
- 編集は1つの `ADMIN_PASSWORD` を共有します(ユーザーごとの権限管理はありません)。
- 在庫調整は「画面を開いたときの値」と違っていたら止まります(他の人の変更を上書きしないため)。その場合は再読み込みしてください。
- 機材の**編集**機能は、ご依頼により含めていません。

## このリポジトリのデプロイ先
- 開発用: Vercel プロジェクト `equipment-list-dev`(`APP_MODE=dev`)
- 公開用: Vercel プロジェクト `equipment-list-prod`(`APP_MODE=prod`)
- データベース・写真: Supabase プロジェクト `equipment-list`(ap-northeast-1)
- `main` に push すると、両方が自動でデプロイされます。
