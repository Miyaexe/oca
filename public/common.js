// 画面共通: サーバー(/api)との通信、開発用サイトのログイン、サイトの種類(dev / prod)の判定
(function () {
  const KEY = 'equipment-admin-pw';
  const store = {
    get() { try { return sessionStorage.getItem(KEY) || ''; } catch (e) { return ''; } },
    set(v) { try { sessionStorage.setItem(KEY, v); } catch (e) {} },
    clear() { try { sessionStorage.removeItem(KEY); } catch (e) {} },
  };
  let config = null;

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

  // パスワード入力ダイアログ(開発用サイトのみ)
  function askPassword(message) {
    return new Promise(resolve => {
      const dlg = document.createElement('dialog');
      dlg.style.cssText = 'border:2px solid #222;border-radius:6px;padding:20px;max-width:340px;font:14px/1.5 "Hiragino Sans","Meiryo",sans-serif';
      dlg.innerHTML = '<h2 style="margin:0 0 6px;font-size:18px">開発用サイト</h2><p style="margin:0 0 10px;font-size:13px;color:#555"></p>' +
        '<form method="dialog"><input type="password" autocomplete="current-password" aria-label="パスワード" style="width:100%;padding:8px;border:1px solid #bbb;border-radius:4px;font:inherit">' +
        '<div style="text-align:right;margin-top:12px"><button style="padding:6px 16px;border:1px solid #222;border-radius:4px;background:#222;color:#fff;font:inherit;cursor:pointer">ログイン</button></div></form>';
      dlg.querySelector('p').textContent = message || 'パスワードを入力してください';
      dlg.addEventListener('cancel', e => e.preventDefault()); // Escで閉じない
      document.body.append(dlg);
      dlg.addEventListener('close', () => { const v = dlg.querySelector('input').value; dlg.remove(); resolve(v); });
      dlg.showModal();
      dlg.querySelector('input').focus();
    });
  }

  async function login(message) {
    for (let msg = message; ; msg = 'パスワードが違います。もう一度入力してください') {
      store.set(await askPassword(msg));
      try { await raw('login', 'POST', {}); return; }
      catch (e) { if (e.status !== 401) throw e; store.clear(); }
    }
  }

  window.appReady = (async () => {
    if (document.readyState === 'loading') await new Promise(r => document.addEventListener('DOMContentLoaded', r));
    config = await raw('config', 'GET');
    document.documentElement.dataset.mode = config.mode;
    if (config.mode === 'dev') {
      if (!document.title.startsWith('【開発】')) document.title = '【開発】' + document.title;
      if (!store.get()) await login(); else { try { await raw('login', 'POST', {}); } catch (e) { if (e.status === 401) { store.clear(); await login('もう一度ログインしてください'); } else throw e; } }
    } else if (document.documentElement.hasAttribute('data-devonly-page')) {
      location.replace('/'); // 公開用サイトには登録画面はない
      await new Promise(() => {});
    }
    return config;
  })();

  const GET_ACTIONS = ['products', 'status', 'config'];
  window.api = async function api(name, body) {
    await window.appReady;
    const method = GET_ACTIONS.includes(name) ? 'GET' : 'POST';
    try { return await raw(name, method, method === 'POST' ? (body || {}) : undefined); }
    catch (e) {
      if (e.status !== 401 || config.mode !== 'dev') throw e;
      store.clear(); await login('ログインの有効期限が切れました');
      return raw(name, method, method === 'POST' ? (body || {}) : undefined);
    }
  };
  window.appConfig = () => config;
})();
