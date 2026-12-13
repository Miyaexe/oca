const test = require('node:test');
const assert = require('node:assert');
const { route } = require('../lib/router');
const { createFake } = require('./fake-supabase');

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]).toString('base64');
const DEV = { APP_MODE: 'dev', ADMIN_PASSWORD: 'pw-test', NODE_ENV: 'test', PROD_URL: 'https://prod.example' };
const PROD = { APP_MODE: 'prod', ADMIN_PASSWORD: 'pw-test', NODE_ENV: 'test' };

function client(db, env) {
  const getDb = () => db;
  return async (action, body, { pw = env.ADMIN_PASSWORD, method, query } = {}) => route(
    { action, method: method || (body === undefined ? 'GET' : 'POST'), headers: pw ? { 'x-admin-password': pw } : {}, body, query }, getDb, env);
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
  const pub = await dev('publish', { version: 'v1', note: '初回' });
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
  await dev('publish', { version: 'v2' });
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
  const r = (await ok('publish', { version: 'v1' })).body;
  assert.equal(r.code, 'started'); assert.deepEqual(calls, [['https://hook.example/x', 'POST']]);
  st = (await ok('status')).body; assert.equal(st.codeChanged, false);
  const bad = mk(async () => { throw new Error('net'); });
  env.VERCEL_GIT_COMMIT_SHA = 'def456';
  assert.equal((await bad('publish', { version: 'v9' })).body.code, 'failed');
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

test('履歴: バージョン名・変更の詳細・プレビュー・ロールバック', async () => {
  const db = createFake(), dev = client(db, DEV), prod = client(db, PROD);
  const A = (await dev('register', { category: '映像', name: 'A機', stock: '1' })).body.id;
  await dev('register', { category: '音響', name: 'B機' });
  // バージョン名は必須・重複不可・次の候補を提案
  assert.equal((await dev('publish', {})).status, 400);
  assert.equal((await dev('status')).body.nextVersion, 'v1');
  const p1 = await dev('publish', { version: 'v1.0', note: '最初の公開' });
  assert.equal(p1.status, 200);
  assert.equal((await dev('publish', { version: 'V1.0' })).status, 409);
  assert.equal((await dev('status')).body.nextVersion, 'v1.1');
  // 開発用で変更(在庫変更・追加・削除)して v1.1
  const rows = db._tables.equipment_dev;
  rows.find(r => r.id === A).stock = '9'; rows.find(r => r.id === A).name = 'A機改';
  await dev('register', { category: '照明', name: 'C機' });
  const Bid = rows.find(r => r.name === 'B機').id;
  await dev('delete', { id: Bid, name: 'B機' });
  assert.equal((await dev('publish', { version: 'v1.1', note: '調整' })).status, 200);
  // 履歴: 新しい順・変更内容の詳細
  const h = (await dev('history')).body.history;
  assert.deepEqual(h.map(x => x.version), ['v1.1', 'v1.0']);
  assert.equal(h[0].latest, true); assert.equal(h[0].note, '調整');
  assert.deepEqual(h[0].changes.counts, { added: 1, changed: 1, removed: 1 });
  assert.equal(h[0].changes.added[0].name, 'C機'); assert.equal(h[0].changes.removed[0].name, 'B機');
  assert.deepEqual(h[0].changes.changed[0].fields.map(f => [f.field, f.from, f.to]), [['製品名', 'A機', 'A機改'], ['在庫数', '1', '9']]);
  // プレビュー: その版の公開用データ(開発用だけ・今の公開用は変わらない)
  const pv = await dev('products', undefined, { query: { version: h[1].id } });
  assert.deepEqual(names(pv), ['A機', 'B機']); assert.equal(pv.body.version.version, 'v1.0');
  assert.equal((await prod('products', undefined, { query: { version: h[1].id } })).status, 403);
  assert.equal((await dev('products', undefined, { query: { version: 'x' } })).status, 400);
  assert.deepEqual(names(await prod('products')), ['A機改', 'C機']);
  // ロールバック: v1.0 の内容に戻り、履歴に残る。1つ前の公開用データは取り消せる
  assert.equal((await prod('rollback', { id: h[1].id }, { pw: '' })).status, 403);
  const rb = await dev('rollback', { id: h[1].id });
  assert.equal(rb.status, 200); assert.equal(rb.body.version, 'v1.0');
  assert.deepEqual(names(await prod('products')), ['A機', 'B機']);
  const h2 = (await dev('history')).body.history;
  assert.equal(h2[0].kind, 'rollback'); assert.equal(h2[0].version, 'v1.0 に戻した');
  assert.equal((await dev('rollback', { id: '00000000-0000-4000-8000-0000000000ff' })).status, 404);
  assert.equal((await dev('restore', {})).status, 200); // ロールバックも1世代前に取り消せる
  assert.deepEqual(names(await prod('products')), ['A機改', 'C機']);
  // 履歴の版が使っている写真は、機材を消しても残る
  const id = (await dev('register', { category: '映像', name: 'P', photo: JPEG })).body.id;
  await dev('publish', { version: 'v2' });
  const path = db._tables.equipment_dev.find(r => r.id === id).image_path;
  await dev('delete', { id, name: 'P' }); await prod('delete', { id, name: 'P' });
  assert.ok(db._files.has(path));
});

test('管理者ページ: 機材の情報(カテゴリー順)+発注日・納品日・保管場所を任意で保存', async () => {
  const db = createFake(), prod = client(db, PROD), dev = client(db, DEV);
  const a = (await prod('register', { category: '音響', name: 'スピーカー', maker: 'M', tags: 'Speaker', stock: '2' })).body.id;
  const v = (await prod('register', { category: '映像', name: 'カメラ', maker: 'S', stock: '1' })).body.id;
  let rows = (await prod('admin', undefined, { pw: '' })).body.rows;
  assert.deepEqual(rows.map(r => [r.category, r.name, r.tags, r.stock, r.orderedOn, r.tempLocation]), [['映像', 'カメラ', '', '1', '', ''], ['音響', 'スピーカー', 'Speaker', '2', '', '']]);
  assert.equal((await prod('adminsave', { id: v, orderedOn: '2026-12-01', deliveredOn: '2026-12-10', tempLocation: '倉庫A', finalLocation: '棚3' }, { pw: '' })).status, 200);
  assert.equal((await prod('adminsave', { id: v, tempLocation: '事務所' }, { pw: '' })).status, 200); // 一部だけの更新は他を消さない
  rows = (await prod('admin', undefined, { pw: '' })).body.rows;
  assert.deepEqual([rows[0].orderedOn, rows[0].deliveredOn, rows[0].tempLocation, rows[0].finalLocation], ['2026-12-01', '2026-12-10', '事務所', '棚3']);
  assert.equal((await prod('adminsave', { id: v, orderedOn: '' }, { pw: '' })).status, 200); // 空にすると消える
  assert.equal((await prod('admin', undefined, { pw: '' })).body.rows[0].orderedOn, '');
  assert.equal((await prod('adminsave', { id: v, orderedOn: '12/01' }, { pw: '' })).status, 400);
  assert.equal((await prod('adminsave', { id: v }, { pw: '' })).status, 400);
  assert.equal((await prod('adminsave', { id: '00000000-0000-4000-8000-0000000000ff', tempLocation: 'x' }, { pw: '' })).status, 409);
  // 開発用はパスワードが必要・データは別
  assert.equal((await dev('admin', undefined, { pw: '' })).status, 401);
  assert.equal((await dev('admin')).body.rows.length, 0);
});

test('履歴: 画面・コードも記録し、ロールバックでセットで戻せる', async () => {
  const db = createFake(), calls = [];
  const base = { ...DEV, DEPLOY_HOOK_URL: 'https://hook.example/x', DEPLOY_GIT_ORG: 'org', DEPLOY_GIT_REPO: 'repo', DEPLOY_PROJECT_ID: 'prj_1', DEPLOY_TEAM_ID: 'team_1' };
  const f = async (u, o) => { calls.push([u, o.method, o.body && JSON.parse(o.body)]); return { ok: true }; };
  const mk = env => (action, body) => route({ action, method: body === undefined ? 'GET' : 'POST', headers: { 'x-admin-password': 'pw-test' }, body }, () => db, env, { fetch: f });
  const v1 = mk({ ...base, VERCEL_GIT_COMMIT_SHA: 'aaa1111', VERCEL_GIT_COMMIT_MESSAGE: '最初の画面\n詳細' });
  await v1('register', { category: '映像', name: 'X' });
  await v1('publish', { version: 'v1' });
  const v2 = mk({ ...base, VERCEL_GIT_COMMIT_SHA: 'bbb2222', VERCEL_GIT_COMMIT_MESSAGE: '画面を変更', VERCEL_API_TOKEN: 'tok' });
  await v2('register', { category: '映像', name: 'Y' });
  await v2('publish', { version: 'v2' });
  calls.length = 0;
  let h = (await v2('history')).body;
  assert.equal(h.codeRollback, true);
  assert.deepEqual(h.history.map(x => [x.version, x.codeSha, x.codeMessage]), [['v2', 'bbb2222', '画面を変更'], ['v1', 'aaa1111', '最初の画面']]);
  // 画面・コードごと v1 に戻す → v1 のコミットで公開用を再デプロイ
  const r = (await v2('rollback', { id: h.history[1].id })).body;
  assert.equal(r.code, 'started');
  const [url, method, body] = calls.at(-1);
  assert.match(url, /api\.vercel\.com\/v13\/deployments.*teamId=team_1/); assert.equal(method, 'POST');
  assert.deepEqual(body.gitSource, { type: 'github', org: 'org', repo: 'repo', ref: 'main', sha: 'aaa1111' });
  assert.equal(body.project, 'prj_1'); assert.equal(body.target, 'production');
  h = (await v2('history')).body;
  assert.equal(h.history[0].kind, 'rollback'); assert.equal(h.history[0].codeSha, 'aaa1111'); // ロールバックの履歴にも戻した先のコードを記録
  // データだけ戻す指定ならデプロイしない / トークン未設定なら案内
  calls.length = 0;
  assert.equal((await v2('rollback', { id: h.history[2].id, withCode: false })).body.code, 'none');
  assert.equal(calls.length, 0);
  const noTok = mk({ ...base, VERCEL_GIT_COMMIT_SHA: 'ccc3333' });
  assert.equal((await noTok('history')).body.codeRollback, false);
  assert.equal((await noTok('rollback', { id: h.history[2].id })).body.code, 'unconfigured');
});
