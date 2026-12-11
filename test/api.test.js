const test = require('node:test');
const assert = require('node:assert');
const { route } = require('../lib/router');
const { createFake } = require('./fake-supabase');

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]).toString('base64');
const DEV = { APP_MODE: 'dev', ADMIN_PASSWORD: 'pw-test', NODE_ENV: 'test', PROD_URL: 'https://prod.example' };
const PROD = { APP_MODE: 'prod', NODE_ENV: 'test' };

function client(db, env) {
  const getDb = () => db;
  return async (action, body, { pw = env.ADMIN_PASSWORD, method } = {}) => route(
    { action, method: method || (body === undefined ? 'GET' : 'POST'), headers: pw ? { 'x-admin-password': pw } : {}, body }, getDb, env);
}

test('公開用サイトは閲覧のみ・編集系はすべて403', async () => {
  const db = createFake(); const prod = client(db, PROD);
  assert.equal((await prod('config')).body.mode, 'prod');
  assert.equal((await prod('products')).status, 200);
  for (const a of ['register', 'adjust', 'move', 'delete', 'publish']) assert.equal((await prod(a, {})).status, 403, a);
  assert.equal((await prod('status')).status, 403);
  assert.equal((await prod('login', {})).status, 404);
});

test('APP_MODE が未設定・不正なら公開用(閲覧専用)として動く', async () => {
  for (const env of [{ NODE_ENV: 'test' }, { APP_MODE: 'develop', NODE_ENV: 'test', ADMIN_PASSWORD: 'x' }]) {
    const c = client(createFake(), env);
    assert.equal((await c('config')).body.mode, 'prod');
    assert.equal((await c('register', { category: '映像', name: 'x' })).status, 403);
  }
});

test('開発用サイトはパスワード必須(未設定なら全拒否)', async () => {
  const dev = client(createFake(), DEV);
  assert.equal((await dev('products', undefined, { pw: '' })).status, 401);
  assert.equal((await dev('products', undefined, { pw: 'wrong' })).status, 401);
  assert.equal((await dev('products')).status, 200);
  assert.equal((await dev('login', {})).status, 200);
  assert.equal((await dev('login', {}, { pw: 'bad' })).status, 401);
  const noPw = client(createFake(), { APP_MODE: 'dev', NODE_ENV: 'test' });
  assert.equal((await noPw('products', undefined, { pw: 'anything' })).status, 500);
  assert.equal((await dev('config')).body.prodUrl, 'https://prod.example');
});

test('登録→一覧→在庫調整→並べ替え→削除→公開→写真の掃除', async () => {
  const db = createFake(), dev = client(db, DEV), prod = client(db, PROD);

  const r1 = await dev('register', { category: '映像', name: 'A機', maker: 'BMD', tags: 'モニタ', stock: '3', permanent: true,
    specs: [{ label: '映像入力', value: 'HDMI' }, { label: '重量', value: '0.4kg' }, { label: 'a:b', value: 'x\ny' }], photo: JPEG });
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  const r2 = await dev('register', { category: '音響', name: 'B機', stock: '' });
  assert.equal(r2.status, 200);
  const r3 = await dev('register', { category: '映像', name: 'C機' });

  let list = (await dev('products')).body.products;
  assert.deepEqual(list.map(p => p['製品名']), ['A機', 'B機', 'C機']);
  const a = list[0];
  assert.equal(a['常設'], 'TRUE');
  assert.match(a['画像'], /^https:\/\/.+\/equipment-photos\/.+\.jpg$/);
  assert.equal(a['仕様'], '映像入力:HDMI\n重量:0.4kg\nab:x y'); // 項目名の「:」と改行は除く
  assert.equal(list[1]['常設'], 'FALSE');

  // 公開前は、公開用サイトに何も出ない
  assert.equal((await prod('products')).body.products.length, 0);
  let st = (await dev('status')).body;
  assert.deepEqual([st.changes.added, st.changes.any, st.devCount, st.prodCount], [3, true, 3, 0]);

  // 在庫調整(在庫+常設)
  let r = await dev('adjust', { id: a._row, name: 'A機', oldStock: '3', newStock: '5', oldPerm: true, newPerm: false });
  assert.deepEqual(r.body, { stock: '5', perm: false });
  // 古い画面からの更新は止める
  r = await dev('adjust', { id: a._row, name: 'A機', oldStock: '3', newStock: '9', oldPerm: false, newPerm: false });
  assert.equal(r.status, 409);
  r = await dev('adjust', { id: a._row, name: 'A機', oldStock: '5', newStock: '-1', oldPerm: false, newPerm: false });
  assert.equal(r.status, 400);
  r = await dev('adjust', { id: a._row, name: 'A機', oldStock: '5', newStock: null, oldPerm: false, newPerm: false });
  assert.equal(r.status, 400); // 変更なし
  r = await dev('adjust', { id: a._row, name: 'ちがう名前', oldStock: '5', newStock: '6', oldPerm: false, newPerm: false });
  assert.equal(r.status, 409);
  r = await dev('adjust', { id: 'not-a-uuid', name: 'A機', oldStock: '5', newStock: '6' });
  assert.equal(r.status, 400);
  // 常設だけ変更
  r = await dev('adjust', { id: a._row, name: 'A機', oldStock: '5', newStock: null, oldPerm: false, newPerm: true });
  assert.deepEqual(r.body, { stock: '5', perm: true });

  // 並べ替え
  r = await dev('move', { idA: list[0]._row, idB: list[2]._row });
  assert.equal(r.status, 200);
  list = (await dev('products')).body.products;
  assert.deepEqual(list.map(p => p['製品名']), ['C機', 'B機', 'A機']);
  assert.equal((await dev('move', { idA: list[0]._row, idB: '00000000-0000-4000-8000-ffffffffffff' })).status, 409);

  // 公開
  const pub = await dev('publish', {});
  assert.equal(pub.status, 200);
  assert.equal(pub.body.count, 3);
  let pl = (await prod('products')).body.products;
  assert.deepEqual(pl.map(p => p['製品名']), ['C機', 'B機', 'A機']);
  assert.equal(pl[2]['在庫数'], '5');
  st = (await dev('status')).body;
  assert.equal(st.changes.any, false);
  assert.ok(st.publishedAt);

  // 開発側だけ変更 → 差分が出て、公開側は変わらない
  const aId = list.find(p => p['製品名'] === 'A機')._row;
  await dev('adjust', { id: aId, name: 'A機', oldStock: '5', newStock: '7', oldPerm: true, newPerm: true });
  st = (await dev('status')).body;
  assert.deepEqual([st.changes.changed, st.changes.added, st.changes.removed, st.changes.reordered], [1, 0, 0, false]);
  assert.equal((await prod('products')).body.products.find(p => p['製品名'] === 'A機')['在庫数'], '5');
  await dev('move', { idA: list[0]._row, idB: list[1]._row });
  assert.equal((await dev('status')).body.changes.reordered, true);

  // 削除: 公開側がまだ使っている写真は残す
  const photoPath = [...db._files.keys()][0];
  assert.equal(db._files.size, 1);
  let del = await dev('delete', { id: aId, name: 'A機' });
  assert.deepEqual(del.body, { photo: 'shared' });
  assert.ok(db._files.has(photoPath));
  assert.equal((await dev('delete', { id: aId, name: 'A機' })).status, 409); // 二重削除
  assert.equal((await dev('status')).body.changes.removed, 1);

  // 公開すると、公開側からも消え、使われなくなった写真は(猶予時間を過ぎていれば)掃除される
  db._files.get(photoPath).created_at = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
  const pub2 = await dev('publish', {});
  assert.equal(pub2.body.removedPhotos, 1);
  assert.equal(db._files.size, 0);
  assert.equal((await prod('products')).body.products.length, 2);

  // 写真なしの機材の削除 / 公開前の写真は即削除
  const r4 = await dev('register', { category: '照明', name: 'D機', photo: JPEG });
  const d4 = (await dev('products')).body.products.find(p => p['製品名'] === 'D機');
  assert.equal(db._files.size, 1);
  assert.deepEqual((await dev('delete', { id: d4._row, name: 'D機' })).body, { photo: 'deleted' });
  assert.equal(db._files.size, 0);
  const c = (await dev('products')).body.products.find(p => p['製品名'] === 'C機');
  assert.deepEqual((await dev('delete', { id: c._row, name: 'C機' })).body, { photo: 'none' });
});

test('登録の入力チェックと写真の検証', async () => {
  const db = createFake(), dev = client(db, DEV);
  assert.equal((await dev('register', { category: 'その他', name: 'x' })).status, 400);
  assert.equal((await dev('register', { category: '映像', name: '  ' })).status, 400);
  assert.equal((await dev('register', { category: '映像', name: 'x', photo: Buffer.from('<html>').toString('base64') })).status, 400);
  assert.equal((await dev('register', { category: '映像', name: 'x', photo: 'A'.repeat(4000001) })).status, 400);
  assert.equal(db._files.size, 0);
  assert.equal(db._tables.equipment_dev.length, 0);
  // 数式っぽい文字列もそのまま文字として保存される(DBなので実行されない)
  assert.equal((await dev('register', { category: 'ケーブル', name: '=SUM(1)', specs: [{ label: '長さ', value: '5m' }] })).status, 200);
  assert.equal((await dev('products')).body.products[0]['製品名'], '=SUM(1)');
  assert.equal((await dev('nope', {})).status, 404);
  assert.equal((await dev('register', undefined, { method: 'GET' })).status, 405);
});
