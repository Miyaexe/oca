// 機材リストの処理本体。db は Supabase クライアント(テストでは偽物を渡す)
const crypto = require('crypto');

const CATEGORIES = ['映像', '音響', '照明', 'バッテリー', 'ケーブル'];
const BUCKET = 'equipment-photos';
const TABLES = { dev: 'equipment_dev', prod: 'equipment_prod' };
const STALE = '一覧が古い可能性があります。ページを再読み込みしてから、もう一度お試しください';
const MAX_PHOTO_BASE64 = 4000000; // Vercel のリクエスト上限(4.5MB)に収まる大きさ
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ORPHAN_MIN_AGE_MS = 60 * 60 * 1000; // 登録直後の写真を掃除で消さないための猶予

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

async function register(db, body) {
  const d = body || {};
  const name = clean(d.name, 200);
  if (!name || !CATEGORIES.includes(d.category)) throw new HttpError(400, 'カテゴリーと製品名は必須です');
  const specs = (Array.isArray(d.specs) ? d.specs : []).slice(0, 60)
    .map(s => ({ label: clean(s && s.label, 60).replace(/[:：]/g, ''), value: clean(s && s.value, 300) }))
    .filter(s => s.label && s.value);
  const stock = clean(d.stock, 20);

  let path = '';
  if (d.photo) {
    if (typeof d.photo !== 'string' || d.photo.length > MAX_PHOTO_BASE64) throw new HttpError(400, '写真のサイズが大きすぎます');
    const buf = Buffer.from(d.photo, 'base64');
    if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) throw new HttpError(400, '写真はJPEG形式で送ってください');
    path = crypto.randomUUID() + '.jpg';
    await must(db.storage.from(BUCKET).upload(path, buf, { contentType: 'image/jpeg', upsert: false }), '写真の保存');
  }
  const { data, error } = await db.from(TABLES.dev).insert({
    category: d.category, name, maker: clean(d.maker, 200), tags: clean(d.tags, 300),
    stock, spec: specs.map(s => s.label + ':' + s.value).join('\n'), image_path: path, permanent: !!d.permanent,
  }).select().single();
  if (error) {
    if (path) await db.storage.from(BUCKET).remove([path]).catch(() => {});
    throw new HttpError(500, '登録に失敗しました: ' + error.message);
  }
  return { ok: true, id: data.id };
}

// 他の人が変更・削除したあとの古い画面から操作しても、上書きしないようにする
async function adjust(db, body) {
  const id = needId(body.id);
  const wantStock = body.newStock !== null && body.newStock !== undefined;
  const wantPerm = body.newPerm !== null && body.newPerm !== undefined && body.newPerm !== body.oldPerm;
  if (wantStock && !(/^\d+$/.test(String(body.newStock)) && Number(body.newStock) <= 100000)) throw new HttpError(400, '在庫数は0以上の整数で入力してください');
  if (!wantStock && !wantPerm) throw new HttpError(400, '変更がありません');

  let q = db.from(TABLES.dev).update({
    ...(wantStock ? { stock: String(Number(body.newStock)) } : {}),
    ...(wantPerm ? { permanent: !!body.newPerm } : {}),
  }).eq('id', id).eq('name', String(body.name ?? ''));
  if (wantStock) q = q.eq('stock', String(body.oldStock ?? ''));
  if (wantPerm) q = q.eq('permanent', !!body.oldPerm);
  const rows = await must(q.select(), '在庫の更新');
  if (!rows || rows.length === 0) throw new HttpError(409, STALE);
  return { stock: rows[0].stock, perm: rows[0].permanent };
}

async function move(db, body) {
  const a = needId(body.idA), b = needId(body.idB);
  const { error } = await db.rpc('swap_equipment_positions', { a, b });
  if (error) throw new HttpError(/not_found/.test(error.message) ? 409 : 500, /not_found/.test(error.message) ? STALE : '並べ替えに失敗しました: ' + error.message);
  return { ok: true };
}

async function photoInUse(db, path) {
  for (const t of Object.values(TABLES)) {
    const rows = await must(db.from(t).select('id').eq('image_path', path).limit(1), '写真の使用状況の確認');
    if (rows.length) return true;
  }
  return false;
}

async function remove(db, body) {
  const id = needId(body.id);
  const rows = await must(db.from(TABLES.dev).delete().eq('id', id).eq('name', String(body.name ?? '')).select(), '削除');
  if (!rows || rows.length === 0) throw new HttpError(409, STALE);
  const path = rows[0].image_path;
  if (!path) return { photo: 'none' };
  // 公開用サイトがまだ使っている写真は消さない(次の「公開」のあとに掃除される)
  if (await photoInUse(db, path)) return { photo: 'shared' };
  const { error } = await db.storage.from(BUCKET).remove([path]);
  return { photo: error ? 'failed' : 'deleted' };
}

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
  const order = rows => rows.filter(r => (rows === devRows ? prod : dev).has(r.id)).map(r => r.id).join(',');
  const reordered = order(devRows) !== order(prodRows);
  return { added, changed, removed, reordered, any: !!(added || changed || removed || reordered) };
}

async function status(db) {
  const cols = 'id,position,' + FIELDS.join(',');
  const [dev, prod, meta] = await Promise.all([
    must(db.from(TABLES.dev).select(cols).order('position', { ascending: true }), '開発用データの読み込み'),
    must(db.from(TABLES.prod).select(cols).order('position', { ascending: true }), '公開用データの読み込み'),
    must(db.from('publish_meta').select('published_at').eq('id', 1).maybeSingle(), '公開日時の読み込み'),
  ]);
  return { devCount: dev.length, prodCount: prod.length, publishedAt: meta ? meta.published_at : null, changes: diff(dev, prod) };
}

// どちらのテーブルからも使われていない古い写真を消す(失敗しても公開自体は成功扱い)
async function cleanupPhotos(db) {
  const used = new Set();
  for (const t of Object.values(TABLES)) {
    (await must(db.from(t).select('image_path'), '写真の確認')).forEach(r => r.image_path && used.add(r.image_path));
  }
  const stale = [];
  for (let offset = 0; ; offset += 1000) {
    const files = await must(db.storage.from(BUCKET).list('', { limit: 1000, offset }), '写真の一覧取得');
    files.forEach(f => {
      const age = f.created_at ? Date.now() - new Date(f.created_at).getTime() : 0;
      if (f.id !== null && f.id !== undefined && !used.has(f.name) && age > ORPHAN_MIN_AGE_MS) stale.push(f.name);
    });
    if (files.length < 1000) break;
  }
  if (stale.length) await db.storage.from(BUCKET).remove(stale);
  return stale.length;
}

async function publish(db) {
  const { data, error } = await db.rpc('publish_equipment');
  if (error) throw new HttpError(500, '公開に失敗しました(公開用サイトは変わっていません): ' + error.message);
  let removedPhotos = 0;
  try { removedPhotos = await cleanupPhotos(db); } catch (e) { /* 掃除に失敗しても公開は完了している */ }
  return { count: data, removedPhotos, publishedAt: new Date().toISOString() };
}

module.exports = { CATEGORIES, TABLES, HttpError, STALE, listProducts, register, adjust, move, remove, status, publish, diff, cleanupPhotos };
