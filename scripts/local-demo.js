// Supabase なしで画面を試すデモ用サーバー(データはメモリ上だけ。止めると消える)。開発用と公開用でデータは別々
//   node scripts/local-demo.js        → 開発用 http://localhost:3000 / 公開用 http://localhost:3001
const http = require('http'), fs = require('fs'), path = require('path');
const { route } = require('../lib/router');
const { createFake } = require('../test/fake-supabase');

const db = createFake();
const PUB = path.join(__dirname, '..', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css' };

function serve(port, env) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/api/')) {
      let raw = ''; for await (const c of req) raw += c;
      const out = await route({ method: req.method, action: url.pathname.slice(5), headers: req.headers, body: raw ? JSON.parse(raw) : undefined, query: Object.fromEntries(url.searchParams) }, () => db, env);
      res.writeHead(out.status, { 'Content-Type': 'application/json', ...out.headers }); return res.end(JSON.stringify(out.body));
    }
    let p = url.pathname === '/' ? '/index.html' : url.pathname;
    if (!path.extname(p)) p += '.html';
    const file = path.join(PUB, path.normalize(p));
    if (!file.startsWith(PUB) || !fs.existsSync(file)) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' }); res.end(fs.readFileSync(file));
  }).listen(port, () => console.log(env.APP_MODE + ' → http://localhost:' + port));
}
const DEV_PORT = Number(process.env.DEV_PORT || 3000), PROD_PORT = Number(process.env.PROD_PORT || 3001);
serve(DEV_PORT, { APP_MODE: 'dev', ADMIN_PASSWORD: 'demo', NODE_ENV: 'test', PROD_URL: 'http://localhost:' + PROD_PORT });
serve(PROD_PORT, { APP_MODE: 'prod', ADMIN_PASSWORD: 'demo', NODE_ENV: 'test' });
console.log('管理者パスワード(両方): demo');
