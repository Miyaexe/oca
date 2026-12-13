// リクエストの振り分けと認証。Vercel の関数(api/[action].js)とテストの両方から使う
//   APP_MODE=prod : 公開用サイト(本番データ equipment_prod)。閲覧も編集もパスワード不要(誰でも可)
//   APP_MODE=dev  : 開発用サイト(デバッグ用データ equipment_dev)。閲覧も編集もパスワードが必要。公開用への反映(publish)はここだけ
const crypto = require('crypto');
const A = require('./actions');

const sha = s => crypto.createHash('sha256').update(String(s)).digest();
function passwordOk(given, expected) {
  if (!expected || !given) return false;
  return crypto.timingSafeEqual(sha(given), sha(expected));
}

// APP_MODE が dev 以外(未設定・書き間違い)なら、本番データを使う prod として動く
const modeOf = env => (String(env.APP_MODE).trim().toLowerCase() === 'dev' ? 'dev' : 'prod');

const json = (status, body, headers = {}) => ({ status, body, headers: { 'Cache-Control': 'no-store', ...headers } });

/** req: {method, action, headers, body}  → {status, body, headers} */
async function route(req, getDb, env = process.env, opts = {}) {
  try {
    const mode = modeOf(env), action = req.action, method = (req.method || 'GET').toUpperCase();
    const WRITE = { register: A.register, update: A.update, adminsave: A.adminSave, adjust: A.adjust, move: A.move, delete: A.remove };

    if (action === 'config') {
      if (method !== 'GET') return json(405, { error: 'GET で呼んでください' });
      return json(200, { mode, categories: A.CATEGORIES, prodUrl: mode === 'dev' ? (env.PROD_URL || '') : '', repoUrl: mode === 'dev' && env.DEPLOY_GIT_ORG && env.DEPLOY_GIT_REPO ? 'https://github.com/' + env.DEPLOY_GIT_ORG + '/' + env.DEPLOY_GIT_REPO : '' });
    }

    const deployOpts = { token: env.VERCEL_API_TOKEN, teamId: env.DEPLOY_TEAM_ID, projectId: env.DEPLOY_PROJECT_ID, org: env.DEPLOY_GIT_ORG, repo: env.DEPLOY_GIT_REPO, fetch: opts.fetch };
    const given = req.headers['x-admin-password'];
    const isAdmin = passwordOk(given, env.ADMIN_PASSWORD);
    const needLogin = async () => {
      if (!env.ADMIN_PASSWORD) return json(500, { error: 'ADMIN_PASSWORD が未設定です(Vercel の Environment Variables を確認してください)' });
      await new Promise(r => setTimeout(r, env.NODE_ENV === 'test' ? 0 : 400)); // 総当たり対策の小さな待ち
      return json(401, { error: 'パスワードが違います' });
    };

    if (action === 'login') return (mode === 'prod' || isAdmin) ? json(200, { ok: true, mode }) : needLogin();

    if (action === 'admin') { // 管理者ページの表(公開用はログイン不要、開発用はパスワードが必要)
      if (method !== 'GET') return json(405, { error: 'GET で呼んでください' });
      if (mode === 'dev' && !isAdmin) return needLogin();
      return json(200, await A.adminList(getDb(), mode));
    }
    if (action === 'products') {
      if (method !== 'GET') return json(405, { error: 'GET で呼んでください' });
      if (mode === 'dev' && !isAdmin) return needLogin(); // 開発用サイトは閲覧にもパスワードが必要
      if (req.query && req.query.version) { // 履歴のある版のプレビュー(開発用だけ)
        if (mode !== 'dev') return json(403, { error: '開発用サイトでだけ使えます' });
        return json(200, await A.historyProducts(getDb(), req.query.version));
      }
      const res = await A.listProducts(getDb(), mode);
      return json(200, res);
    }

    if (WRITE[action]) { // 編集: 公開用は誰でも可、開発用はパスワードが必要
      if (method !== 'POST') return json(405, { error: 'POST で呼んでください' });
      if (mode === 'dev' && !isAdmin) return needLogin();
      return json(200, await WRITE[action](getDb(), req.body || {}, mode));
    }
    // 開発用 → 公開用への反映は、開発用サイトからだけ(管理者のみ)
    if (['status', 'publish', 'restore', 'history', 'rollback'].includes(action)) {
      if (mode !== 'dev') return json(403, { error: '開発用サイトでだけ使えます' });
      if (!isAdmin) return needLogin();
      if (action === 'history') return method === 'GET' ? json(200, await A.history(getDb(), deployOpts)) : json(405, { error: 'GET で呼んでください' });
      if (action === 'status') return method === 'GET' ? json(200, await A.status(getDb(), { hookUrl: env.DEPLOY_HOOK_URL, sha: env.VERCEL_GIT_COMMIT_SHA })) : json(405, { error: 'GET で呼んでください' });
      if (method !== 'POST') return json(405, { error: 'POST で呼んでください' });
      if (action === 'restore') return json(200, await A.restore(getDb()));
      if (action === 'rollback') return json(200, await A.rollback(getDb(), req.body || {}, deployOpts));
      return json(200, await A.publish(getDb(), { hookUrl: env.DEPLOY_HOOK_URL, sha: env.VERCEL_GIT_COMMIT_SHA, fetch: opts.fetch, version: (req.body || {}).version, note: (req.body || {}).note, message: env.VERCEL_GIT_COMMIT_MESSAGE }));
    }
    return json(404, { error: '不明な操作です' });
  } catch (e) {
    return json(e.status || 500, { error: e.message || '処理に失敗しました' });
  }
}

module.exports = { route, modeOf, passwordOk };
