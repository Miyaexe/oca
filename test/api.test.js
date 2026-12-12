const test = require('node:test');
const assert = require('node:assert');
const { route } = require('../lib/router');
const { createFake } = require('./fake-supabase');

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]).toString('base64');
const DEV = { APP_MODE: 'dev', ADMIN_PASSWORD: 'pw-test', NODE_ENV: 'test', PROD_URL: 'https://prod.example' };
const PROD = { APP_MODE: 'prod', ADMIN_PASSWORD: 'pw-test', NODE_ENV: 'test' };

function client(db, env) {
  const getDb = () => db;
  return async (action, body, { pw = env.ADMIN_PASSWORD, method } = {}) => route(
    { action, method: method || (body === undefined ? 'GET' : 'POST'), headers: pw ? { 'x-admin-password': pw } : {}, body }, getDb, env);
}
const names = res => res.body.products.map(p => p['製品名']);

test('公開用: ログイン不要で閲覧も編集もできる(反映・状況は開発用だけ)', async () => {
  const db = createFake(); const prod = client(db, PROD);
  assert.equal((await prod('config')).body.mode, 'prod');
  assert.equal((await prod('products', undefined, { pw: '' })).status, 200);
  const r = await prod('register', { category: '映像', name: '誰でも' }, { pw: '' });
  assert.equal(r.status, 200);
  assert.equal((await prod('login', {}, { pw: '' })).status, 200);
  assert.equal((await prod('products', undefined, { pw: '' })).headers['Cache-Control'], 'no-store');
  for (const a of ['publish', 'restore']) assert.equal((await prod(a, {}, { pw: '' })).status, 403);
  assert.equal((await prod('status', undefined, { pw: '' })).status, 403);
});

test('APP_MODE が未設定・不正なら公開用(本番データ)として動く', async () => {
  for (const env of [{ NODE_ENV: 'test', ADMIN_PASSWORD: 'x' }, { APP_MODE: 'develop', NODE_ENV: 'test', ADMIN_PASSWORD: 'x' }]) {
    const db = createFake(), c = client(db, env);
    assert.equal((await c('config')).body.mode, 'prod');
    await c('register', { category: '映像', name: 'x' });
    assert.equal(db._tables.equipment_prod.length, 1);
    assert.equal(db._tables.equipment_dev.length, 0);
  }
});

test('開発用: 閲覧にもパスワード必須・ADMIN_PASSWORD 未設定なら全拒否', async () => {
  const dev = client(createFake(), DEV);
  assert.equal((await dev('products', undefined, { pw: '' })).status, 401);
  assert.equal((await dev('products', undefined, { pw: 'wrong' })).status, 401);
  assert.equal((await dev('products')).status, 200);
  assert.equal((await dev('config')).body.prodUrl, 'https://prod.example');
  const noPw = client(createFake(), { APP_MODE: 'dev', NODE_ENV: 'test' });
  assert.equal((await noPw('products', undefined, { pw: 'anything' })).status, 500);
  const noPwProd = client(createFake(), { APP_MODE: 'prod', NODE_ENV: 'test' });
  assert.equal((await noPwProd('products', undefined, { pw: '' })).status, 200); // 閲覧は可
  assert.equal((await noPwProd('register', { category: '映像', name: 'x' }, { pw: '' })).status, 200); // 公開用は編集も可
  assert.equal((await client(createFake(), { APP_MODE: 'dev', NODE_ENV: 'test' })('register', { category: '映像', name: 'x' }, { pw: '' })).status, 500);
});

test('開発用と公開用のデータは別々(開発用の操作は公開用に影響しない)', async () => {
  const db = createFake(), dev = client(db, DEV), prod = client(db, PROD);
  await prod('register', { category: '映像', name: '本番A' });
  await dev('register', { category: '映像', name: 'テストA' });
  assert.deepEqual(names(await prod('products')), ['本番A']);
  assert.deepEqual(names(await dev('products')), ['テストA']);
  const t = (await dev('products')).body.products[0];
  await dev('delete', { id: t._row, name: 'テストA' });
  assert.deepEqual(names(await prod('products')), ['本番A']);
});

for (const [label, env, other] of [['公開用', PROD, DEV], ['開発用', DEV, PROD]]) {
  test(label + ': 登録→一覧→在庫調整→並べ替え→削除', async () => {
    const db = createFake(), c = client(db, env);
    const r1 = await c('register', { category: '映像', name: 'A機', maker: 'BMD', tags: 'モニタ', stock: '3', permanent: true,
      specs: [{ label: '映像入力', value: 'HDMI' }, { label: '重量', value: '0.4kg' }, { label: 'a:b', value: 'x\ny' }], photo: JPEG });
    assert.equal(r1.status, 200, JSON.stringify(r1.body));
    await c('register', { category: '音響', name: 'B機', stock: '' });
    await c('register', { category: '映像', name: 'C機' });
    let list = (await c('products')).body.products;
    assert.deepEqual(list.map(p => p['製品名']), ['A機', 'B機', 'C機']);
    const a = list[0];
    assert.equal(a['常設'], 'TRUE');
    assert.match(a['画像'], /^https:\/\/.+\/equipment-photos\/.+\.jpg$/);
    assert.equal(a['仕様'], '映像入力:HDMI\n重量:0.4kg\nab:x y');

    let r = await c('adjust', { id: a._row, name: 'A機', oldStock: '3', newStock: '5', oldPerm: true, newPerm: false });
    assert.deepEqual(r.body, { stock: '5', perm: false });
    assert.equal((await c('adjust', { id: a._row, name: 'A機', oldStock: '3', newStock: '9', oldPerm: false, newPerm: false })).status, 409); // 古い画面
    assert.equal((await c('adjust', { id: a._row, name: 'A機', oldStock: '5', newStock: '-1', oldPerm: false, newPerm: false })).status, 400);
    assert.equal((await c('adjust', { id: a._row, name: 'A機', oldStock: '5', newStock: null, oldPerm: false, newPerm: false })).status, 400);
    assert.equal((await c('adjust', { id: a._row, name: 'ちがう', oldStock: '5', newStock: '6', oldPerm: false, newPerm: false })).status, 409);
    assert.equal((await c('adjust', { id: 'not-a-uuid', name: 'A機', oldStock: '5', newStock: '6' })).status, 400);
    r = await c('adjust', { id: a._row, name: 'A機', oldStock: '5', newStock: null, oldPerm: false, newPerm: true });
    assert.deepEqual(r.body, { stock: '5', perm: true });

    assert.equal((await c('move', { idA: list[0]._row, idB: list[2]._row })).status, 200);
    list = (await c('products')).body.products;
    assert.deepEqual(list.map(p => p['製品名']), ['C機', 'B機', 'A機']);
    assert.equal((await c('move', { idA: list[0]._row, idB: '00000000-0000-4000-8000-ffffffffffff' })).status, 409);

    // 新規登録は、並べ替え後でも末尾に追加される
    await c('register', { category: '照明', name: 'D機' });
    assert.deepEqual(names(await c('products')), ['C機', 'B機', 'A機', 'D機']);

    // 削除: 写真付きは写真も消える。二重削除は止める
    assert.equal(db._files.size, 1);
    assert.deepEqual((await c('delete', { id: a._row, name: 'A機' })).body, { photo: 'deleted' });
    assert.equal(db._files.size, 0);
    assert.equal((await c('delete', { id: a._row, name: 'A機' })).status, 409);
    const b = list.find(p => p['製品名'] === 'B機');
    assert.deepEqual((await c('delete', { id: b._row, name: 'B機' })).body, { photo: 'none' });
  });
}

test('開発用と公開用が同じ写真を使っているとき、片方で削除しても写真は残る', async () => {
  const db = createFake(), dev = client(db, DEV), prod = client(db, PROD);
  await dev('register', { category: '映像', name: 'X', photo: JPEG });
  const path = [...db._files.keys()][0];
  db._tables.equipment_prod.push({ ...db._tables.equipment_dev[0] }); // 公開用へコピーした状態
  const x = (await dev('products')).body.products[0];
  assert.deepEqual((await dev('delete', { id: x._row, name: 'X' })).body, { photo: 'shared' });
  assert.ok(db._files.has(path));
  const y = (await prod('products')).body.products[0];
  assert.deepEqual((await prod('delete', { id: y._row, name: 'X' })).body, { photo: 'deleted' }); // 最後の1件を消すと写真も消える
  assert.equal(db._files.size, 0);
});

test('登録の入力チェックと写真の検証', async () => {
  const db = createFake(), c = client(db, PROD);
  assert.equal((await c('register', { category: 'その他', name: 'x' })).status, 400);
  assert.equal((await c('register', { category: '映像', name: '  ' })).status, 400);
  assert.equal((await c('register', { category: '映像', name: 'x', photo: Buffer.from('<html>').toString('base64') })).status, 400);
  assert.equal((await c('register', { category: '映像', name: 'x', photo: 'A'.repeat(4000001) })).status, 400);
  assert.equal(db._files.size, 0);
  assert.equal(db._tables.equipment_prod.length, 0);
  assert.equal((await c('register', { category: 'ケーブル', name: '=SUM(1)', specs: [{ label: '長さ', value: '5m' }] })).status, 200);
  assert.equal((await c('products')).body.products[0]['製品名'], '=SUM(1)');
  assert.equal((await c('nope', {})).status, 404);
  assert.equal((await c('register', undefined, { method: 'GET' })).status, 405);
  assert.equal((await c('publish', {})).status, 403); // 公開用サイトからは反映できない
  assert.equal((await c('status')).status, 403);
  assert.equal((await c('restore', {})).status, 403);
});

test('開発用 → 公開用への反映: 差分表示・バックアップ・取り消し', async () => {
  const db = createFake(), dev = client(db, DEV), prod = client(db, PROD);
  // 認証: パスワードなし/誤りは拒否
  for (const a of ['publish', 'restore']) assert.equal((await dev(a, {}, { pw: 'wrong' })).status, 401);
  assert.equal((await dev('status', undefined, { pw: '' })).status, 401);
  assert.equal((await dev('publish', undefined, { method: 'GET' })).status, 405);

  // 公開用に本番データ、開発用には別の内容
  await prod('register', { category: '映像', name: '本番だけ' });
  await prod('register', { category: '音響', name: '共通', stock: '1' });
  db._tables.equipment_dev = db._tables.equipment_prod.map(r => ({ ...r })); // 同じ内容から始める
  let st = (await dev('status')).body;
  assert.equal(st.changes.any, false); assert.equal(st.hasBackup, false);

  // 開発用で: 本番だけ を削除 / 共通 を変更 / 新規追加
  const devList = (await dev('products')).body.products;
  await dev('delete', { id: devList.find(p => p['製品名'] === '本番だけ')._row, name: '本番だけ' });
  const k = devList.find(p => p['製品名'] === '共通');
  await dev('adjust', { id: k._row, name: '共通', oldStock: '1', newStock: '9', oldPerm: false, newPerm: null });
  await dev('register', { category: '照明', name: '新規X' });
  st = (await dev('status')).body;
  assert.deepEqual([st.changes.added, st.changes.changed, st.changes.removed, st.changes.any], [1, 1, 1, true]);
  assert.deepEqual(names(await prod('products')).sort(), ['共通', '本番だけ']); // まだ公開用は変わらない

  // 反映
  const pub = await dev('publish', {});
  assert.equal(pub.status, 200); assert.equal(pub.body.count, 2);
  assert.deepEqual(names(await prod('products')).sort(), ['共通', '新規X']);
  assert.equal((await prod('products')).body.products.find(p => p['製品名'] === '共通')['在庫数'], '9');
  st = (await dev('status')).body;
  assert.equal(st.changes.any, false); assert.equal(st.hasBackup, true); assert.ok(st.publishedAt);

  // 取り消し: 反映前(本番だけ・共通=1)に戻る。2回目は取り消せない
  const rs = await dev('restore', {});
  assert.equal(rs.status, 200);
  assert.deepEqual(names(await prod('products')).sort(), ['共通', '本番だけ']);
  assert.equal((await prod('products')).body.products.find(p => p['製品名'] === '共通')['在庫数'], '1');
  assert.equal((await dev('restore', {})).status, 409);
  assert.equal((await dev('status')).body.hasBackup, false);

  // 並び順だけの差分も検出
  await dev('publish', {});
  const l = (await dev('products')).body.products;
  await dev('move', { idA: l[0]._row, idB: l[1]._row });
  assert.deepEqual([(await dev('status')).body.changes.reordered, (await dev('status')).body.changes.any], [true, true]);
});

test('バックアップが使っている写真は、削除しても消さない', async () => {
  const db = createFake(), dev = client(db, DEV);
  await dev('register', { category: '映像', name: 'P', photo: JPEG });
  const id = (await dev('products')).body.products[0]._row;
  db._tables.equipment_prod_backup.push({ ...db._tables.equipment_dev[0] });
  assert.deepEqual((await dev('delete', { id, name: 'P' })).body, { photo: 'shared' });
  assert.equal(db._files.size, 1);
});

test('反映: Deploy Hook で画面・コードも公開用へ(失敗しても結果に出る)', async () => {
  const db = createFake(); const calls = [];
  const env = { ...DEV, DEPLOY_HOOK_URL: 'https://hook.example/x', VERCEL_GIT_COMMIT_SHA: 'abc123' };
  const mk = f => (action, body, o = {}) => route({ action, method: body === undefined ? 'GET' : 'POST', headers: { 'x-admin-password': 'pw-test' }, body }, () => db, env, { fetch: f });
  const ok = mk(async (u, o) => { calls.push([u, o.method]); return { ok: true }; });
  let st = (await ok('status')).body;
  assert.equal(st.codeDeploy, true); assert.equal(st.codeChanged, true);
  const r = (await ok('publish', {})).body;
  assert.equal(r.code, 'started'); assert.deepEqual(calls, [['https://hook.example/x', 'POST']]);
  st = (await ok('status')).body; assert.equal(st.codeChanged, false);
  const bad = mk(async () => { throw new Error('net'); });
  env.VERCEL_GIT_COMMIT_SHA = 'def456';
  assert.equal((await bad('publish', {})).body.code, 'failed');
  assert.equal((await bad('status')).body.codeChanged, true); // 失敗したので未反映のまま
});

test('編集: 登録済みの内容を更新できる(写真は新しく選んだ・削除したときだけ変わる)', async () => {
  const db = createFake(), c = client(db, PROD);
  const id = (await c('register', { category: '映像', name: '旧名', maker: 'A', stock: '1', photo: JPEG, specs: [{ label: '映像入力', value: 'HDMI×1' }] })).body.id;
  const row = () => db._tables.equipment_prod.find(r => r.id === id);
  const oldPath = row().image_path; assert.ok(oldPath);
  // 写真は触らず内容だけ変更 → 写真はそのまま
  let r = await c('update', { id, category: '音響', name: '新名', maker: 'B', stock: '5', tags: 'x', permanent: true, specs: [{ label: '音声入力', value: 'XLR×2' }] });
  assert.equal(r.status, 200);
  assert.deepEqual([row().category, row().name, row().maker, row().stock, row().permanent, row().spec, row().image_path], ['音響', '新名', 'B', '5', true, '音声入力:XLR×2', oldPath]);
  // 新しい写真 → 差し替わり、古い写真は(誰も使っていなければ)削除
  await c('update', { id, category: '音響', name: '新名', photo: JPEG });
  assert.notEqual(row().image_path, oldPath);
  // 写真の削除
  await c('update', { id, category: '音響', name: '新名', removePhoto: true });
  assert.equal(row().image_path, '');
  // 入力の検証・存在しない機材
  assert.equal((await c('update', { id, category: '音響', name: '' })).status, 400);
  assert.equal((await c('update', { id: '00000000-0000-4000-8000-000000000000', category: '音響', name: 'z' })).status, 409);
  // 開発用はパスワードが必要
  assert.equal((await client(db, DEV)('update', { id, category: '音響', name: 'q' }, { pw: '' })).status, 401);
});
