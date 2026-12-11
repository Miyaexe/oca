// スプレッドシート「在庫」を CSV でダウンロードして、開発用テーブルに取り込む(写真は取り込まれません)
//   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... node scripts/import-csv.mjs 在庫.csv
// 取り込み先は equipment_dev(開発用)。内容を確認してから、画面の「公開する」で公開用に反映してください。
import fs from 'node:fs';
import { createClient } from '@supabase/supabase-js';

function parseCsv(text) { // 引用符・改行入りのセルに対応した最小限のCSV読み取り
  const rows = []; let row = [], cell = '', q = false;
  text = text.replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(x => x !== ''));
}

const file = process.argv[2];
if (!file) { console.error('使い方: node scripts/import-csv.mjs 在庫.csv'); process.exit(1); }
const [head, ...body] = parseCsv(fs.readFileSync(file, 'utf8'));
const at = h => head.indexOf(h);
const CATS = ['映像', '音響', '照明', 'バッテリー', 'ケーブル'];
const rows = body.map(r => ({
  category: r[at('カテゴリー')] || '', name: r[at('製品名')] || '', maker: r[at('メーカー')] || '', tags: r[at('タグ')] || '',
  stock: r[at('在庫数')] || '', spec: r[at('仕様')] || '', image_path: '',
  permanent: at('常設') >= 0 && /^true$/i.test(r[at('常設')] || ''),
})).filter(r => r.name);
const bad = rows.filter(r => !CATS.includes(r.category));
if (bad.length) { console.error('カテゴリーが 映像/音響/照明/バッテリー/ケーブル 以外の行があります:', bad.map(r => r.name).join(', ')); process.exit(1); }

const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const { error } = await db.from('equipment_dev').insert(rows); // 配列の順に表示順が振られる
if (error) { console.error('取り込みに失敗しました:', error.message); process.exit(1); }
console.log(rows.length + ' 件を equipment_dev に取り込みました。写真は画面の登録画面から付け直してください。');
