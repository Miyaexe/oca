// Supabase クライアント(サーバー専用。service_role キーを使うので、画面側のコードには絶対に入れない)
const { createClient } = require('@supabase/supabase-js');

let client = null;
function getDb() {
  if (client) return client;
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw Object.assign(new Error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY が未設定です(Vercel の Environment Variables を確認してください)'), { status: 500 });
  client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return client;
}
module.exports = { getDb };
