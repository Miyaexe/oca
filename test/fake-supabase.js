// テスト用の簡易 Supabase(メモリ上)。このアプリが使う呼び出しだけを再現する
function createFake() {
  const tables = { equipment_dev: [], equipment_prod: [], equipment_prod_backup: [], publish_meta: [{ id: 1, published_at: null, backup_at: null }], publish_history: [], publish_history_items: [], equipment_admin_dev: [], equipment_admin_prod: [] };
  const files = new Map(); // path -> {created_at}
  let seq = 0, pos = 0, tick = 0;
  const uuid = () => { seq++; const h = seq.toString(16).padStart(12, '0'); return `00000000-0000-4000-8000-${h}`; };

  function builder(table) {
    let upsertKey = null, op = 'select', payload = null, filters = [], order = null, lim = null, wantRows = false, single = null;
    const api = {
      select(cols) { if (op === 'select') op = 'select'; else wantRows = true; return api; },
      upsert(obj, o) { op = 'upsert'; payload = obj; upsertKey = o && o.onConflict; return api; },
      insert(obj) { op = 'insert'; payload = obj; return api; },
      update(obj) { op = 'update'; payload = obj; return api; },
      delete() { op = 'delete'; return api; },
      eq(k, v) { filters.push([k, v]); return api; },
      order(k, o) { order = [k, !(o && o.ascending === false)]; return api; },
      limit(n) { lim = n; return api; },
      single() { single = 'single'; return api; },
      maybeSingle() { single = 'maybe'; return api; },
      then(res, rej) { return Promise.resolve(run()).then(res, rej); },
    };
    function run() {
      const rows = tables[table];
      const match = r => filters.every(([k, v]) => r[k] === v);
      let out;
      if (op === 'insert') {
        const r = { id: uuid(), created_at: new Date().toISOString(), ...payload };
        if (r.position === undefined) r.position = ++pos;
        rows.push(r); out = [r];
        if (!wantRows && !single) return { data: null, error: null };
      } else if (op === 'upsert') {
        const ex = rows.find(r => r[upsertKey] === payload[upsertKey]);
        if (ex) Object.assign(ex, payload); else rows.push({ ...payload });
        return { data: null, error: null };
      } else if (op === 'update') {
        out = rows.filter(match); out.forEach(r => Object.assign(r, payload));
        if (!wantRows) return { data: null, error: null };
      } else if (op === 'delete') {
        out = rows.filter(match); tables[table] = rows.filter(r => !match(r));
        if (!wantRows) return { data: null, error: null };
      } else {
        out = rows.filter(match);
        if (order) out = [...out].sort((a, b) => (a[order[0]] > b[order[0]] ? 1 : -1) * (order[1] ? 1 : -1));
        if (lim != null) out = out.slice(0, lim);
      }
      out = out.map(r => ({ ...r }));
      if (single === 'single') return out.length === 1 ? { data: out[0], error: null } : { data: null, error: { message: 'no row' } };
      if (single === 'maybe') return { data: out[0] || null, error: null };
      return { data: out, error: null };
    }
    return api;
  }

  const db = {
    _tables: tables, _files: files,
    from: t => builder(t),
    rpc: async (name, args) => {
      const snapshot = (kind, version, note, changes, sha, rows) => {
        const h = { id: uuid(), version, note, kind, published_at: new Date(Date.now() + (++tick)).toISOString(), count: rows.length, changes, code_sha: sha || null };
        tables.publish_history.push(h);
        rows.forEach(r => tables.publish_history_items.push({ history_id: h.id, id: r.id, position: r.position, category: r.category, name: r.name, maker: r.maker, tags: r.tags, stock: r.stock, spec: r.spec, image_path: r.image_path, permanent: r.permanent }));
        return h;
      };
      if (name === 'publish_equipment') {
        tables.equipment_prod_backup = tables.equipment_prod.map(r => ({ ...r }));
        tables.equipment_prod = tables.equipment_dev.map(r => ({ ...r }));
        Object.assign(tables.publish_meta[0], { published_at: new Date().toISOString(), backup_at: new Date().toISOString() });
        const h = snapshot('publish', args.p_version, args.p_note, args.p_changes, args.p_code_sha, tables.equipment_prod);
        return { data: { count: tables.equipment_prod.length, history_id: h.id }, error: null };
      }
      if (name === 'rollback_to_version') {
        const src = tables.publish_history.find(h => h.id === args.p_history);
        if (!src) return { data: null, error: { message: 'not_found' } };
        const items = tables.publish_history_items.filter(i => i.history_id === src.id).sort((a, b) => a.position - b.position);
        tables.equipment_prod_backup = tables.equipment_prod.map(r => ({ ...r }));
        tables.equipment_prod = items.map(({ history_id, ...r }) => ({ ...r }));
        Object.assign(tables.publish_meta[0], { published_at: new Date().toISOString(), backup_at: new Date().toISOString() });
        const h = snapshot('rollback', src.version + ' に戻した', '', args.p_changes, null, tables.equipment_prod);
        return { data: { count: items.length, history_id: h.id, version: src.version }, error: null };
      }
      if (name === 'restore_equipment') {
        if (!tables.publish_meta[0].backup_at) return { data: null, error: { message: 'no_backup' } };
        tables.equipment_prod = tables.equipment_prod_backup.map(r => ({ ...r }));
        tables.equipment_prod_backup = []; tables.publish_meta[0].backup_at = null;
        return { data: tables.equipment_prod.length, error: null };
      }
      if (name === 'swap_positions') {
        const rows = tables[args.tbl];
        if (!rows) return { data: null, error: { message: 'bad_table' } };
        const a = rows.find(r => r.id === args.a), b = rows.find(r => r.id === args.b);
        if (!a || !b) return { data: null, error: { message: 'not_found' } };
        [a.position, b.position] = [b.position, a.position];
        return { data: null, error: null };
      }
      return { data: null, error: { message: 'unknown rpc' } };
    },
    storage: { from: () => ({
      upload: async (p, buf) => { if (files.has(p)) return { data: null, error: { message: 'exists' } }; files.set(p, { created_at: new Date().toISOString(), size: buf.length }); return { data: { path: p }, error: null }; },
      remove: async paths => { paths.forEach(p => files.delete(p)); return { data: [], error: null }; },
      list: async () => ({ data: [...files.entries()].map(([name, m]) => ({ name, id: 'x', created_at: m.created_at })), error: null }),
      getPublicUrl: p => ({ data: { publicUrl: 'https://example.supabase.co/storage/v1/object/public/equipment-photos/' + p } }),
    }) },
  };
  return db;
}
module.exports = { createFake };
