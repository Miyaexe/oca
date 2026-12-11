// リクエストの振り分けと認証。Vercel の関数(api/[action].js)とテストの両方から使う
const crypto = require('crypto');
const A = require('./actions');

const sha = s => crypto.createHash('sha256').update(String(s)).digest();
function passwordOk(given, expected) {
  if (!expected || !given) return false;
  return crypto.timingSafeEqual(sha(given), sha(expected));
}

// APP_MODE が dev 以外(未設定・書き間違い)なら閲覧専用の prod として動く(安全側)
const modeOf = env => (String(env.APP_MODE).trim().toLowerCase() === 'dev' ? 'dev' : 'prod');

const json = (status, body, headers = {}) => ({ status, body, headers: { 'Cache-Control': 'no-store', ...headers } });

/** req: {method, action, headers, body}  → {status, body, headers} */
async function route(req, getDb, env = process.env) {
  try {
    const mode = modeOf(env), action = req.action, method = (req.method || 'GET').toUpperCase();
    const WRITE = { register: A.register, adjust: A.adjust, move: A.move, delete: A.remove };

    if (action === 'config') {
      if (method !== 'GET') return json(405, { error: 'GET で呼んでください' });
      return json(200, { mode, categories: A.CATEGORIES, prodUrl: mode === 'dev' ? (env.PROD_URL || '') : '' });
    }

    if (mode === 'dev') { // 開発用サイトは、読み取りも含めてパスワードが必要
      if (!env.ADMIN_PASSWORD) return json(500, { error: '開発用サイトの ADMIN_PASSWORD が未設定です(Vercel の Environment Variables を確認してください)' });
      const given = req.headers['x-admin-password'];
      if (!passwordOk(given, env.ADMIN_PASSWORD)) {
        await new Promise(r => setTimeout(r, env.NODE_ENV === 'test' ? 0 : 400)); // 総当たり対策の小さな待ち
        return json(401, { error: 'パスワードが違います' });
      }
    }

    if (action === 'login') return mode === 'dev' ? json(200, { ok: true }) : json(404, { error: '公開用サイトにログインはありません' });

    if (action === 'products') {
      if (method !== 'GET') return json(405, { error: 'GET で呼んでください' });
      const res = await A.listProducts(getDb(), mode);
      // 公開用は少しだけキャッシュして高速化(公開ボタンの反映は数十秒以内)
      return json(200, res, mode === 'prod' ? { 'Cache-Control': 'public, s-maxage=15, stale-while-revalidate=60' } : {});
    }

    // ここから先は開発用サイトだけ(公開用サイトからはデータを書き換えられない)
    if (mode !== 'dev') return json(403, { error: '公開用サイトでは編集できません' });
    if (method !== 'POST' && action !== 'status') return json(405, { error: 'POST で呼んでください' });
    if (action === 'status') return json(200, await A.status(getDb()));
    if (action === 'publish') return json(200, await A.publish(getDb()));
    if (WRITE[action]) return json(200, await WRITE[action](getDb(), req.body || {}));
    return json(404, { error: '不明な操作です' });
  } catch (e) {
    return json(e.status || 500, { error: e.message || '処理に失敗しました' });
  }
}

module.exports = { route, modeOf, passwordOk };
