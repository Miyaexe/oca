// 画面共通: サーバー(/api)との通信、管理者ログイン、サイトの種類(dev / prod)の判定
//   公開用(prod): 閲覧は誰でも可。編集ボタンは「管理者ログイン」後だけ表示
//   開発用(dev) : 開いたらすぐログイン(閲覧も編集もパスワードが必要)
(function () {
  const KEY = 'equipment-admin-pw';
  const store = {
    get() { try { return sessionStorage.getItem(KEY) || ''; } catch (e) { return ''; } },
    set(v) { try { sessionStorage.setItem(KEY, v); } catch (e) {} },
    clear() { try { sessionStorage.removeItem(KEY); } catch (e) {} },
  };
  let config = null;
  const setAdmin = on => { document.documentElement.dataset.admin = on ? '1' : '0'; };
  setAdmin(false);

  async function raw(name, method, body) {
    const headers = { 'Accept': 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const pw = store.get();
    if (pw) headers['x-admin-password'] = pw;
    let res;
    try { res = await fetch('/api/' + name, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store' }); }
    catch (e) { throw new Error('サーバーに接続できません。通信状況を確認してください'); }
    let data = null;
    try { data = await res.json(); } catch (e) { /* JSON 以外 */ }
    if (!res.ok) throw Object.assign(new Error((data && data.error) || ('サーバーエラー (' + res.status + ')')), { status: res.status });
    return data;
  }

  // パスワード入力ダイアログ。cancelable のときは「キャンセル」で null を返す
  function askPassword(message, cancelable) {
    return new Promise(resolve => {
      const dlg = document.createElement('dialog');
      dlg.style.cssText = 'border:2px solid #222;border-radius:6px;padding:20px;max-width:340px;font:14px/1.5 "Hiragino Sans","Meiryo",sans-serif';
      const btn = 'padding:6px 16px;border:1px solid #222;border-radius:4px;font:inherit;cursor:pointer;';
      dlg.innerHTML = '<h2 style="margin:0 0 6px;font-size:18px"></h2><p style="margin:0 0 10px;font-size:13px;color:#555"></p>' +
        '<form method="dialog"><input type="password" autocomplete="current-password" aria-label="パスワード" style="width:100%;padding:8px;border:1px solid #bbb;border-radius:4px;font:inherit">' +
        '<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px">' +
        (cancelable ? '<button type="button" id="pwCancel" style="' + btn + 'background:#fff;color:#222">キャンセル</button>' : '') +
        '<button value="ok" style="' + btn + 'background:#222;color:#fff">ログイン</button></div></form>';
      dlg.querySelector('h2').textContent = config && config.mode === 'dev' ? '開発用サイト' : '管理者ログイン';
      dlg.querySelector('p').textContent = message || 'パスワードを入力してください';
      if (!cancelable) dlg.addEventListener('cancel', e => e.preventDefault()); // Escで閉じない
      document.body.append(dlg);
      dlg.addEventListener('close', () => { const v = dlg.querySelector('input').value; const r = dlg.returnValue; dlg.remove(); resolve(cancelable && r !== 'ok' ? null : v); });
      const cancel = dlg.querySelector('#pwCancel'); // Enterで送信されるのは「ログイン」(キャンセルは type=button)
      if (cancel) cancel.addEventListener('click', () => dlg.close('cancel'));
      dlg.showModal();
      dlg.querySelector('input').focus();
    });
  }

  // ログインできたら true。cancelable でキャンセルしたら false
  async function login(message, cancelable) {
    for (let msg = message; ; msg = 'パスワードが違います。もう一度入力してください') {
      const pw = await askPassword(msg, cancelable);
      if (pw === null) return false;
      store.set(pw);
      try { await raw('login', 'POST', {}); setAdmin(true); return true; }
      catch (e) { if (e.status !== 401) throw e; store.clear(); }
    }
  }
  async function checkStored() { // 保存済みパスワード(このタブの間だけ有効)がまだ使えるか
    if (!store.get()) return false;
    try { await raw('login', 'POST', {}); setAdmin(true); return true; }
    catch (e) { if (e.status === 401) { store.clear(); return false; } throw e; }
  }

  window.appReady = (async () => {
    if (document.readyState === 'loading') await new Promise(r => document.addEventListener('DOMContentLoaded', r));
    config = await raw('config', 'GET');
    document.documentElement.dataset.mode = config.mode;
    if (config.mode === 'dev' && !document.title.startsWith('【開発】')) document.title = '【開発】' + document.title;
    const ok = await checkStored();
    if (!ok) {
      if (config.mode === 'dev') await login();                       // 開発用: 必ずログイン
      else if (document.documentElement.hasAttribute('data-adminonly-page')) { // 公開用の登録画面: ログインできなければ一覧へ
        if (!(await login('機材を登録するには、管理者パスワードが必要です', true))) { location.replace('/'); await new Promise(() => {}); }
      }
    }
    return config;
  })();

  const GET_ACTIONS = ['products', 'config', 'status'];
  window.api = async function api(name, body) {
    await window.appReady;
    const method = GET_ACTIONS.includes(name) ? 'GET' : 'POST';
    const call = () => raw(name, method, method === 'POST' ? (body || {}) : undefined);
    try { return await call(); }
    catch (e) {
      if (e.status !== 401) throw e;
      store.clear(); setAdmin(false);
      if (!(await login('ログインの有効期限が切れました', config.mode !== 'dev'))) throw e;
      return call();
    }
  };
  window.appLogin = async () => (await window.appReady, login('管理者パスワードを入力してください', true));
  window.appLogout = () => { store.clear(); setAdmin(false); };
  window.appConfig = () => config;
  window.appIsAdmin = () => document.documentElement.dataset.admin === '1';
})();
