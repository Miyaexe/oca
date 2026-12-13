// すべての API はここで受ける(/api/products, /api/register, /api/publish ...)
const { route } = require('../lib/router');
const { getDb } = require('../lib/supa');

module.exports = async (req, res) => {
  const out = await route(
    { method: req.method, action: String(req.query.action || ''), headers: req.headers, body: req.body, query: req.query },
    getDb
  );
  Object.entries(out.headers).forEach(([k, v]) => res.setHeader(k, v));
  res.status(out.status).json(out.body);
};
