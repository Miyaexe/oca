// 機材リストの処理本体。db は Supabase クライアント(テストでは偽物を渡す)
const crypto = require('crypto');

const CATEGORIES = ['映像', '音響', '照明', 'バッテリー', 'ケーブル'];
const BUCKET = 'equipment-photos';
const ADMIN_TABLES = { dev: 'equipment_admin_dev', prod: 'equipment_admin_prod' };
const TABLES = { dev: 'equipment_dev', prod: 'equipment_prod' };
const STALE = '一覧が古い可能性があります。ページを再読み込みしてから、もう一度お試しください';
const MAX_PHOTO_BASE64 = 4000000; // Vercel のリクエスト上限(4.5MB)に収まる大きさ
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function must(promise, what) {
  const { data, error } = await promise;
  if (error) throw new HttpError(500, what + 'に失敗しました: ' + (error.message || error));
  return data;
}

const photoUrl = (db, path) => (path ? db.storage.from(BUCKET).getPublicUrl(path).data.publicUrl : '');

// 画面が使う形(スプレッドシート時代と同じ項目名)に変換
function toClient(db, r) {
  return {
    _row: r.id, // 行の識別子(今は行番号ではなく id)
    'カテゴリー': r.category, '製品名': r.name, 'メーカー': r.maker, 'タグ': r.tags,
    '在庫数': r.stock, '仕様': r.spec, '画像': photoUrl(db, r.image_path),
    '常設': r.permanent ? 'TRUE' : 'FALSE',
  };
}

const clean = (v, max) => String(v ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, max);
const needId = id => { if (!UUID.test(String(id))) throw new HttpError(400, '対象の指定が正しくありません'); return String(id); };

async function listProducts(db, mode) {
  const rows = await must(db.from(TABLES[mode]).select('*').order('position', { ascending: true }), '一覧の読み込み');
  return { products: rows.map(r => toClient(db, r)) };
}

function parseInput(d) {
  d = d || {};
  const name = clean(d.name, 200);
  if (!name || !CATEGORIES.includes(d.category)) throw new HttpError(400, 'カテゴリーと製品名は必須です');
  const specs = (Array.isArray(d.specs) ? d.specs : []).slice(0, 60)
    .map(s => ({ label: clean(s && s.label, 60).replace(/[:：]/g, ''), value: clean(s && s.value, 300) }))
    .filter(s => s.label && s.value);
  return { category: d.category, name, maker: clean(d.maker, 200), tags: clean(d.tags, 300), stock: clean(d.stock, 20),
           spec: specs.map(s => s.label + ':' + s.value).join('\n'), permanent: !!d.permanent };
}
async function uploadPhoto(db, photo) {
  if (typeof photo !== 'string' || photo.length > MAX_PHOTO_BASE64) throw new HttpError(400, '写真のサイズが大きすぎます');
  const buf = Buffer.from(photo, 'base64');
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) throw new HttpError(400, '写真はJPEG形式で送ってください');
  const path = crypto.randomUUID() + '.jpg';
  await must(db.storage.from(BUCKET).upload(path, buf, { contentType: 'image/jpeg', upsert: false }), '写真の保存');
  return path;
}
async function register(db, body, mode) {
  const f = parseInput(body);
  const path = body.photo ? await uploadPhoto(db, body.photo) : '';
  const { data, error } = await db.from(TABLES[mode]).insert({ ...f, image_path: path }).select().single();
  if (error) {
    if (path) await db.storage.from(BUCKET).remove([path]).catch(() => {});
    throw new HttpError(500, '登録に失敗しました: ' + error.message);
  }
  return { ok: true, id: data.id };
}
// 登録済みの機材の内容を書き換える(写真は、新しく選んだとき・削除したときだけ変える)
async function update(db, body, mode) {
  const id = needId(body.id);
  const f = parseInput(body);
  const old = await must(db.from(TABLES[mode]).select('image_path').eq('id', id), '機材の読み込み');
  if (!old || old.length === 0) throw new HttpError(409, STALE);
  const oldPath = old[0].image_path || '';
  let path = oldPath;
  if (body.photo) path = await uploadPhoto(db, body.photo);
  else if (body.removePhoto) path = '';
  const { data, error } = await db.from(TABLES[mode]).update({ ...f, image_path: path }).eq('id', id).select();
  if (error || !data || data.length === 0) {
    if (path && path !== oldPath) await db.storage.from(BUCKET).remove([path]).catch(() => {});
    if (error) throw new HttpError(500, '更新に失敗しました: ' + error.message);
    throw new HttpError(409, STALE);
  }
  if (oldPath && oldPath !== path && !(await photoInUse(db, oldPath))) await db.storage.from(BUCKET).remove([oldPath]).catch(() => {});
  return { ok: true, id };
}
async function adjust(db, body, mode) {
  const id = needId(body.id);
  const wantStock = body.newStock !== null && body.newStock !== undefined;
  const wantPerm = body.newPerm !== null && body.newPerm !== undefined && body.newPerm !== body.oldPerm;
  if (wantStock && !(/^\d+$/.test(String(body.newStock)) && Number(body.newStock) <= 100000)) throw new HttpError(400, '在庫数は0以上の整数で入力してください');
  if (!wantStock && !wantPerm) throw new HttpError(400, '変更がありません');

  let q = db.from(TABLES[mode]).update({
    ...(wantStock ? { stock: String(Number(body.newStock)) } : {}),
    ...(wantPerm ? { permanent: !!body.newPerm } : {}),
  }).eq('id', id).eq('name', String(body.name ?? ''));
  if (wantStock) q = q.eq('stock', String(body.oldStock ?? ''));
  if (wantPerm) q = q.eq('permanent', !!body.oldPerm);
  const rows = await must(q.select(), '在庫の更新');
  if (!rows || rows.length === 0) throw new HttpError(409, STALE);
  return { stock: rows[0].stock, perm: rows[0].permanent };
}

async function move(db, body, mode) {
  const a = needId(body.idA), b = needId(body.idB);
  const { error } = await db.rpc('swap_positions', { tbl: TABLES[mode], a, b });
  if (error) throw new HttpError(/not_found/.test(error.message) ? 409 : 500, /not_found/.test(error.message) ? STALE : '並べ替えに失敗しました: ' + error.message);
  return { ok: true };
}

async function photoInUse(db, path) {
  for (const t of [...Object.values(TABLES), 'equipment_prod_backup', 'publish_history_items']) { // バックアップ(取り消し用)・履歴の各版が使う写真も残す
    const rows = await must(db.from(t).select('id').eq('image_path', path).limit(1), '写真の使用状況の確認');
    if (rows.length) return true;
  }
  return false;
}

async function remove(db, body, mode) {
  const id = needId(body.id);
  const rows = await must(db.from(TABLES[mode]).delete().eq('id', id).eq('name', String(body.name ?? '')).select(), '削除');
  if (!rows || rows.length === 0) throw new HttpError(409, STALE);
  const path = rows[0].image_path;
  if (!path) return { photo: 'none' };
  // 開発用と公開用は同じ写真置き場を使うので、もう一方(または他の機材)がまだ使っている写真は消さない
  if (await photoInUse(db, path)) return { photo: 'shared' };
  const { error } = await db.storage.from(BUCKET).remove([path]);
  return { photo: error ? 'failed' : 'deleted' };
}

// ---- 開発用 → 公開用への反映 ----
const FIELDS = ['category', 'name', 'maker', 'tags', 'stock', 'spec', 'image_path', 'permanent'];
const FIELD_LABEL = { category: 'カテゴリー', name: '製品名', maker: 'メーカー', tags: 'タグ', stock: '在庫数', spec: '仕様', image_path: '写真', permanent: '常設' };
const cut = v => { const t = String(v ?? ''); return t.length > 200 ? t.slice(0, 200) + '…' : t; };
// 変更の詳細(履歴に保存し、反映の確認画面にも出す)。dev = 反映する側(新)、prod = 反映される側(旧)
function diff(devRows, prodRows) {
  const prod = new Map(prodRows.map(r => [r.id, r]));
  const dev = new Map(devRows.map(r => [r.id, r]));
  const added = [], changed = [], removed = [];
  devRows.forEach(r => {
    const p = prod.get(r.id);
    if (!p) { added.push({ name: cut(r.name), category: r.category }); return; }
    const fields = FIELDS.filter(f => r[f] !== p[f]).map(f => f === 'image_path'
      ? { field: FIELD_LABEL[f], from: p[f] ? 'あり' : 'なし', to: r[f] ? 'あり' : 'なし' }
      : { field: FIELD_LABEL[f], from: cut(typeof p[f] === 'boolean' ? (p[f] ? 'あり' : 'なし') : p[f]), to: cut(typeof r[f] === 'boolean' ? (r[f] ? 'あり' : 'なし') : r[f]) });
    if (fields.length) changed.push({ name: cut(r.name), category: r.category, fields });
  });
  prodRows.forEach(r => { if (!dev.has(r.id)) removed.push({ name: cut(r.name), category: r.category }); });
  const common = (rows, other) => rows.filter(x => other.has(x.id)).map(x => x.id).join(',');
  const reordered = common(devRows, prod) !== common(prodRows, dev);
  const cap = l => l.slice(0, 200);
  return { added: added.length, changed: changed.length, removed: removed.length, reordered,
           any: !!(added.length || changed.length || removed.length || reordered),
           detail: { added: cap(added), changed: cap(changed), removed: cap(removed), reordered } };
}

const nextVersion = last => { const m = /^(.*?)(\d+)$/.exec(String(last || '').trim()); return m ? m[1] + (Number(m[2]) + 1) : 'v1'; };
const DEV_COLS = 'id,position,' + FIELDS.join(',');
async function status(db, o = {}) {
  const [dev, prod, meta, last] = await Promise.all([
    must(db.from(TABLES.dev).select(DEV_COLS).order('position', { ascending: true }), '開発用データの読み込み'),
    must(db.from(TABLES.prod).select(DEV_COLS).order('position', { ascending: true }), '公開用データの読み込み'),
    must(db.from('publish_meta').select('published_at,backup_at,code_sha').eq('id', 1).maybeSingle(), '公開日時の読み込み'),
    must(db.from('publish_history').select('version').eq('kind', 'publish').order('published_at', { ascending: false }).limit(1), '履歴の読み込み'),
  ]);
  return { devCount: dev.length, prodCount: prod.length, publishedAt: meta ? meta.published_at : null,
           hasBackup: !!(meta && meta.backup_at), backupAt: meta ? meta.backup_at : null, changes: diff(dev, prod),
           codeDeploy: !!o.hookUrl, codeChanged: !!(o.hookUrl && o.sha && (!meta || meta.code_sha !== o.sha)),
           lastVersion: last[0] ? last[0].version : '', nextVersion: nextVersion(last[0] && last[0].version) };
}
async function publish(db, o = {}) {
  const version = clean(o.version, 40), note = clean(o.note, 500);
  if (!version) throw new HttpError(400, 'バージョン名を入力してください');
  const used = await must(db.from('publish_history').select('version').eq('kind', 'publish'), '履歴の読み込み');
  if (used.some(r => r.version.toLowerCase() === version.toLowerCase())) throw new HttpError(409, 'バージョン名「' + version + '」は使われています。別の名前にしてください');
  const [dev, prod] = await Promise.all([
    must(db.from(TABLES.dev).select(DEV_COLS).order('position', { ascending: true }), '開発用データの読み込み'),
    must(db.from(TABLES.prod).select(DEV_COLS).order('position', { ascending: true }), '公開用データの読み込み'),
  ]);
  const ch = diff(dev, prod);
  const { data, error } = await db.rpc('publish_equipment', { p_version: version, p_note: note, p_changes: { ...ch.detail, counts: { added: ch.added, changed: ch.changed, removed: ch.removed } }, p_code_sha: o.sha || null });
  if (error) throw new HttpError(500, '反映に失敗しました(公開用サイトは変わっていません): ' + error.message);
  const out = { count: data.count, version, publishedAt: new Date().toISOString(), code: 'none' };
  if (o.message && data.history_id) await db.from('publish_history').update({ code_message: clean(String(o.message).split('\n')[0], 200) }).eq('id', data.history_id);
  if (o.hookUrl) { // 画面・コードも公開用へ反映(Vercel の Deploy Hook で公開用サイトを再デプロイ)
    try {
      const f = o.fetch || fetch;
      // 公開用プロジェクトの「ビルドするか」の判定(scripts/should-build.sh)が見る依頼時刻を、先に記録する
      await db.from('publish_meta').update({ deploy_requested_at: new Date().toISOString() }).eq('id', 1);
      const r = await f(o.hookUrl, { method: 'POST', signal: AbortSignal.timeout(10000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      out.code = 'started';
      if (o.sha) await db.from('publish_meta').update({ code_sha: o.sha }).eq('id', 1);
    } catch (e) { out.code = 'failed'; }
  }
  return out;
}
// ---- 履歴 ----
async function history(db, o = {}) {
  const rows = await must(db.from('publish_history').select('id,version,note,kind,published_at,count,changes,code_sha,code_message').order('published_at', { ascending: false }).limit(100), '履歴の読み込み');
  return { history: rows.map((r, i) => ({ id: r.id, version: r.version, note: r.note, kind: r.kind, publishedAt: r.published_at, count: r.count, changes: r.changes || {}, codeSha: r.code_sha || '', codeMessage: r.code_message || '', latest: i === 0 })), codeRollback: !!(o.token && o.projectId) };
}
// その版の公開用データ(プレビュー用。一覧と同じ形)
async function historyProducts(db, id) {
  const h = await must(db.from('publish_history').select('id,version,published_at,kind').eq('id', needId(id)), '履歴の読み込み');
  if (!h.length) throw new HttpError(404, 'その履歴は見つかりません');
  const rows = await must(db.from('publish_history_items').select('*').eq('history_id', h[0].id).order('position', { ascending: true }), '履歴の読み込み');
  return { products: rows.map(r => toClient(db, r)), version: { version: h[0].version, publishedAt: h[0].published_at, kind: h[0].kind } };
}
async function rollback(db, body, o = {}) {
  const id = needId(body.id);
  const h = await must(db.from('publish_history').select('id,code_sha,code_message').eq('id', id), '履歴の読み込み');
  if (!h.length) throw new HttpError(404, 'その履歴は見つかりません');
  const [snap, prod] = await Promise.all([
    must(db.from('publish_history_items').select(DEV_COLS).eq('history_id', id).order('position', { ascending: true }), '履歴の読み込み'),
    must(db.from(TABLES.prod).select(DEV_COLS).order('position', { ascending: true }), '公開用データの読み込み'),
  ]);
  const ch = diff(snap, prod);
  const { data, error } = await db.rpc('rollback_to_version', { p_history: id, p_changes: { ...ch.detail, counts: { added: ch.added, changed: ch.changed, removed: ch.removed } } });
  if (error) throw new HttpError(500, 'ロールバックに失敗しました(公開用サイトは変わっていません): ' + error.message);
  const out = { count: data.count, version: data.version, code: 'none' };
  const sha = h[0].code_sha;
  if (sha) await db.from('publish_history').update({ code_sha: sha, code_message: h[0].code_message || '' }).eq('id', data.history_id); // ロールバックの履歴にも、戻した先のコードを記録
  if (body.withCode !== false && sha) { // 画面・コードも、その版のコミットで公開用を再デプロイ
    if (!(o.token && o.projectId)) out.code = 'unconfigured';
    else {
      try {
        const f = o.fetch || fetch;
        await db.from('publish_meta').update({ deploy_requested_at: new Date().toISOString() }).eq('id', 1);
        const r = await f('https://api.vercel.com/v13/deployments?forceNew=1' + (o.teamId ? '&teamId=' + encodeURIComponent(o.teamId) : ''), {
          method: 'POST', signal: AbortSignal.timeout(20000),
          headers: { Authorization: 'Bearer ' + o.token, 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: o.projectName || 'equipment-list-prod', project: o.projectId, target: 'production', gitSource: { type: 'github', org: o.org, repo: o.repo, ref: 'main', sha } }),
        });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        out.code = 'started';
        await db.from('publish_meta').update({ code_sha: sha }).eq('id', 1);
      } catch (e) { out.code = 'failed'; }
    }
  }
  return out;
}
async function restore(db) {
  const { data, error } = await db.rpc('restore_equipment');
  if (error) throw new HttpError(/no_backup/.test(error.message) ? 409 : 500, /no_backup/.test(error.message) ? '取り消せる反映がありません' : '取り消しに失敗しました: ' + error.message);
  return { count: data };
}


// ---- 管理者ページ(発注日・納品日・保管場所) ----
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
async function adminList(db, mode) {
  const [eq, info] = await Promise.all([
    must(db.from(TABLES[mode]).select('id,position,category,name,maker,tags,stock').order('position', { ascending: true }), '機材の読み込み'),
    must(db.from(ADMIN_TABLES[mode]).select('*'), '管理情報の読み込み'),
  ]);
  const byId = new Map(info.map(r => [r.equipment_id, r]));
  const rows = eq.map(r => { const a = byId.get(r.id) || {}; return {
    id: r.id, category: r.category, maker: r.maker, name: r.name, tags: r.tags, stock: r.stock,
    orderedOn: a.ordered_on || '', deliveredOn: a.delivered_on || '', tempLocation: a.temp_location || '', finalLocation: a.final_location || '',
  }; });
  rows.sort((a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category)); // カテゴリー順(同じカテゴリー内は一覧の順)
  return { rows };
}
async function adminSave(db, body, mode) {
  const id = needId(body.id);
  const patch = {};
  for (const [k, col] of [['orderedOn', 'ordered_on'], ['deliveredOn', 'delivered_on']]) {
    if (body[k] === undefined) continue;
    const v = String(body[k] ?? '').trim();
    if (v && !(DATE_RE.test(v) && !isNaN(Date.parse(v)))) throw new HttpError(400, '日付は 年-月-日 の形で入力してください');
    patch[col] = v || null;
  }
  for (const [k, col] of [['tempLocation', 'temp_location'], ['finalLocation', 'final_location']]) {
    if (body[k] !== undefined) patch[col] = clean(body[k], 100);
  }
  if (!Object.keys(patch).length) throw new HttpError(400, '変更がありません');
  const ex = await must(db.from(TABLES[mode]).select('id').eq('id', id), '機材の確認');
  if (!ex.length) throw new HttpError(409, STALE);
  await must(db.from(ADMIN_TABLES[mode]).upsert({ equipment_id: id, ...patch, updated_at: new Date().toISOString() }, { onConflict: 'equipment_id' }), '保存');
  return { ok: true };
}

module.exports = { adminList, adminSave, update, history, historyProducts, rollback, CATEGORIES, TABLES, HttpError, STALE, listProducts, register, adjust, move, remove, status, publish, restore, diff };
