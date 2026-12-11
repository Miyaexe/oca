// ============================================================
//  スプレッドシート「在庫」→ Supabase(開発用テーブル)への一度きりの移行
//  文字データも、Googleドライブの写真も移します。
//
//  【使い方】(今までの GAS プロジェクトで)
//   1. 左の「＋」→「スクリプト」で新しいファイルを作り、この内容を丸ごと貼る(今の Code.gs はそのまま)
//   2. 左の「プロジェクトの設定」(歯車)→「スクリプト プロパティ」に次の2つを追加
//        SUPABASE_URL                = https://cgojjvpqayzgkethcmxd.supabase.co
//        SUPABASE_SERVICE_ROLE_KEY   = (Supabase の秘密キー sb_secret_...)
//   3. エディタで関数 migrateToSupabase を選んで「実行」(初回は権限の許可が出ます)
//   4. 「実行ログ」に結果が出ます。時間切れになったら、もう一度実行すると続きから再開します
//   5. 終わったら、開発用サイトで内容を確認して「公開する」
//   6. 移行が終わったら、スクリプト プロパティの SUPABASE_SERVICE_ROLE_KEY は削除してください
// ============================================================

const MIG_SHEET = '在庫';
const MIG_BUCKET = 'equipment-photos';
const MIG_MAX_BYTES = 5 * 1024 * 1024; // 写真1枚の上限(Supabase 側の設定と同じ)
const MIG_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
const MIG_BUDGET_MS = 5 * 60 * 1000; // GAS の実行上限(6分)の手前で止める

function migrateToSupabase() {
  const started = Date.now();
  const props = PropertiesService.getScriptProperties();
  const base = (props.getProperty('SUPABASE_URL') || '').replace(/\/+$/, '');
  const key = props.getProperty('SUPABASE_SERVICE_ROLE_KEY');
  if (!base || !key) throw new Error('スクリプト プロパティに SUPABASE_URL と SUPABASE_SERVICE_ROLE_KEY を設定してください');
  const auth = { apikey: key, Authorization: 'Bearer ' + key };

  const done = Number(props.getProperty('MIG_DONE') || 0); // 処理済みのシート行数(再開用)
  if (!done) { // 初回だけ: すでにデータがあれば二重登録を防ぐために止める
    const chk = UrlFetchApp.fetch(base + '/rest/v1/equipment_dev?select=id&limit=1', { headers: auth, muteHttpExceptions: true });
    if (chk.getResponseCode() !== 200) throw new Error('Supabase に接続できません: ' + chk.getResponseCode() + ' ' + chk.getContentText());
    if (JSON.parse(chk.getContentText()).length) throw new Error('equipment_dev にすでにデータがあります。二重登録を防ぐため中止しました(空にしてからやり直してください)');
  }

  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(MIG_SHEET);
  if (!sheet) throw new Error('シート「' + MIG_SHEET + '」が見つかりません');
  const values = sheet.getDataRange().getValues();
  const head = values.shift();
  const at = h => head.indexOf(h);
  if (at('製品名') < 0) throw new Error('見出し行に「製品名」がありません');
  const cell = (r, h) => (at(h) < 0 || r[at(h)] === '' || r[at(h)] == null ? '' : String(r[at(h)]));
  const isTrue = v => v === true || /^true$/i.test(String(v));

  const log = [];
  let ok = 0, noPhoto = 0, skippedPhoto = 0, i = done;
  for (; i < values.length; i++) {
    if (Date.now() - started > MIG_BUDGET_MS) { log.push('時間切れのため一旦止めました。もう一度実行すると続きから再開します'); break; }
    const r = values[i];
    if (!cell(r, '製品名')) continue;

    let path = '';
    const ref = cell(r, '画像');
    if (ref) {
      try {
        const blob = /^https?:/.test(ref) ? UrlFetchApp.fetch(ref).getBlob() : DriveApp.getFileById(ref).getBlob();
        const type = String(blob.getContentType()).toLowerCase(), bytes = blob.getBytes();
        if (!MIG_EXT[type]) throw new Error('対応していない形式です(' + type + ')');
        if (bytes.length > MIG_MAX_BYTES) throw new Error('5MBを超えています(' + Math.round(bytes.length / 1048576) + 'MB)');
        const p = Utilities.getUuid() + '.' + MIG_EXT[type];
        const up = UrlFetchApp.fetch(base + '/storage/v1/object/' + MIG_BUCKET + '/' + p, {
          method: 'post', contentType: type, payload: bytes, muteHttpExceptions: true,
          headers: Object.assign({ 'x-upsert': 'false' }, auth),
        });
        if (up.getResponseCode() >= 300) throw new Error('アップロード失敗 ' + up.getResponseCode() + ' ' + up.getContentText());
        path = p;
      } catch (e) {
        skippedPhoto++; log.push('写真を移せませんでした: ' + cell(r, '製品名') + '(' + e.message + ')');
      }
    } else noPhoto++;

    const res = UrlFetchApp.fetch(base + '/rest/v1/equipment_dev', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: Object.assign({ Prefer: 'return=minimal' }, auth),
      payload: JSON.stringify({
        category: cell(r, 'カテゴリー'), name: cell(r, '製品名'), maker: cell(r, 'メーカー'), tags: cell(r, 'タグ'),
        stock: cell(r, '在庫数'), spec: cell(r, '仕様'), image_path: path, permanent: at('常設') >= 0 && isTrue(r[at('常設')]),
      }),
    });
    if (res.getResponseCode() >= 300) {
      if (path) UrlFetchApp.fetch(base + '/storage/v1/object/' + MIG_BUCKET + '/' + path, { method: 'delete', headers: auth, muteHttpExceptions: true });
      props.setProperty('MIG_DONE', String(i));
      throw new Error('「' + cell(r, '製品名') + '」の登録に失敗しました(ここまでは登録済み): ' + res.getResponseCode() + ' ' + res.getContentText());
    }
    ok++;
  }
  props.setProperty('MIG_DONE', String(i));
  const finished = i >= values.length;
  log.unshift((finished ? '移行完了: ' : '途中経過: ') + ok + ' 件を登録(写真なし ' + noPhoto + ' 件 / 写真を移せなかった ' + skippedPhoto + ' 件)');
  if (finished) props.deleteProperty('MIG_DONE');
  Logger.log(log.join('\n'));
  return log.join('\n');
}

// 途中からではなく最初からやり直したいとき(先に Supabase 側の equipment_dev を空にしてください)
function resetMigrationProgress() { PropertiesService.getScriptProperties().deleteProperty('MIG_DONE'); }
