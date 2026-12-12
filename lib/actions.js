// 機材リストの処理本体。db は Supabase クライアント(テストでは偽物を渡す)
const crypto = require('crypto');

const CATEGORIES = ['映像', '音響', '照明', 'バッテリー', 'ケーブル'];
const BUCKET = 'equipment-photos';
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
  for (const t of [...Object.values(TABLES), 'equipment_prod_backup']) { // バックアップ(取り消し用)が使う写真も残す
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
function diff(devRows, prodRows) {
  const prod = new Map(prodRows.map(r => [r.id, r]));
  const dev = new Map(devRows.map(r => [r.id, r]));
  let added = 0, changed = 0, removed = 0;
  devRows.forEach(r => {
    const p = prod.get(r.id);
    if (!p) added++; else if (FIELDS.some(f => r[f] !== p[f])) changed++;
  });
  prodRows.forEach(r => { if (!dev.has(r.id)) removed++; });
  const common = (rows, other) => rows.filter(r => other.has(r.id)).map(r => r.id).join(',');
  const reordered = common(devRows, prod) !== common(prodRows, dev);
  return { added, changed, removed, reordered, any: !!(added || changed || removed || reordered) };
}

async function status(db, o = {}) {
  const cols = 'id,position,' + FIELDS.join(',');
  const [dev, prod, meta] = await Promise.all([
    must(db.from(TABLES.dev).select(cols).order('position', { ascending: true }), '開発用データの読み込み'),
    must(db.from(TABLES.prod).select(cols).order('position', { ascending: true }), '公開用データの読み込み'),
    must(db.from('publish_meta').select('published_at,backup_at,code_sha').eq('id', 1).maybeSingle(), '公開日時の読み込み'),
  ]);
  return { devCount: dev.length, prodCount: prod.length, publishedAt: meta ? meta.published_at : null,
           hasBackup: !!(meta && meta.backup_at), backupAt: meta ? meta.backup_at : null, changes: diff(dev, prod),
           codeDeploy: !!o.hookUrl, codeChanged: !!(o.hookUrl && o.sha && (!meta || meta.code_sha !== o.sha)) };
}

// 公開用を開発用の内容で入れ替える(直前の公開用データは1世代バックアップ)
async function publish(db, o = {}) {
  const { data, error } = await db.rpc('publish_equipment');
  if (error) throw new HttpError(500, '反映に失敗しました(公開用サイトは変わっていません): ' + error.message);
  const out = { count: data, publishedAt: new Date().toISOString(), code: 'none' };
  if (o.hookUrl) { // 画面・コードも公開用へ反映(Vercel の Deploy Hook で公開用サイトを再デプロイ)
    try {
      const f = o.fetch || fetch;
      // 公開用プロジェクトの「ビルドするか」の判定(vercel.json の ignoreCommand 相当)が見る依頼時刻を、先に記録する
      await db.from('publish_meta').update({ deploy_requested_at: new Date().toISOString() }).eq('id', 1);
      const r = await f(o.hookUrl, { method: 'POST', signal: AbortSignal.timeout(10000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      out.code = 'started';
      if (o.sha) await db.from('publish_meta').update({ code_sha: o.sha }).eq('id', 1);
    } catch (e) { out.code = 'failed'; }
  }
  return out;
}

// 直前の反映を取り消す(公開用を反映前の内容に戻す)
async function restore(db) {
  const { data, error } = await db.rpc('restore_equipment');
  if (error) throw new HttpError(/no_backup/.test(error.message) ? 409 : 500, /no_backup/.test(error.message) ? '取り消せる反映がありません' : '取り消しに失敗しました: ' + error.message);
  return { count: data };
}

module.exports = { update, CATEGORIES, TABLES, HttpError, STALE, listProducts, register, adjust, move, remove, status, publish, restore, diff };
