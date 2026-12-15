const test = require('node:test');
const assert = require('node:assert/strict');

// A tela Fila da planilha só vale para o administrador: GET sheetQueue, GET sheetLog e POST resendQueueItem
// passam por requireUser sem "área", então quem só tem Financeiro leva 403 antes de tocar na fila.
const state = { tables: {}, users: [] };
const resetDb = () => {
  state.users = [];
  state.tables = { user_profiles: [], sheet_outbox: [], sheet_sync_log: [], sales: [], sales_employees: [], audit_log: [] };
};

class Query {
  constructor(table) { this.table = table; this.op = 'select'; this.filters = []; this.mode = 'many'; this.opts = {}; }
  select(columns, opts) { if (this.op === 'select') { this.columns = columns; this.opts = opts || {}; } else this.returning = true; return this; }
  insert(rows) { this.op = 'insert'; this.payload = Array.isArray(rows) ? rows : [rows]; return this; }
  update(fields) { this.op = 'update'; this.payload = fields; return this; }
  delete() { this.op = 'delete'; return this; }
  eq(column, value) { this.filters.push(row => row[column] === value); return this; }
  or() { return this; }
  neq(column, value) { this.filters.push(row => row[column] !== value); return this; }
  in(column, values) { this.filters.push(row => values.includes(row[column])); return this; }
  lt(column, value) { this.filters.push(row => row[column] < value); return this; }
  gte() { return this; }
  lte() { return this; }
  order() { return this; }
  limit() { return this; }
  range() { return this; }
  maybeSingle() { this.mode = 'maybe'; return this; }
  single() { this.mode = 'single'; return this; }
  then(resolve, reject) { return Promise.resolve(this.run()).then(resolve, reject); }
  run() {
    if (this.table === 'sheet_outbox' && this.columns === 'entity') return { data: null, error: { code: '42703', message: 'no entity' } };
    const rows = state.tables[this.table];
    if (this.op === 'insert') {
      const defaults = this.table === 'sheet_outbox' ? { status: 'pending', attempts: 0 } : {};
      const made = this.payload.map((row, index) => ({ id: rows.length + index + 1, ...defaults, ...row }));
      rows.push(...made);
      return { data: this.mode === 'single' ? made[0] : made, error: null };
    }
    const matched = rows.filter(row => this.filters.every(filter => filter(row)));
    if (this.op === 'update') { matched.forEach(row => Object.assign(row, this.payload)); return { data: this.returning ? (this.mode === 'single' ? matched[0] : matched) : null, error: null }; }
    if (this.op === 'delete') { state.tables[this.table] = rows.filter(row => !matched.includes(row)); return { data: null, error: null }; }
    if (this.opts.head) return { count: matched.length, error: null };
    if (this.mode === 'maybe' || this.mode === 'single') return { data: matched[0] || null, error: null };
    return { data: matched, error: null };
  }
}

const fakeClient = {
  from: table => new Query(table),
  auth: {
    async getUser(token) {
      const user = state.users.find(entry => entry.token === token);
      return user ? { data: { user: { id: user.id, email: user.email } }, error: null } : { data: { user: null }, error: { status: 401, message: 'bad' } };
    }
  }
};

const sdkPath = require.resolve('@supabase/supabase-js');
require.cache[sdkPath] = { id: sdkPath, filename: sdkPath, loaded: true, exports: { createClient: () => fakeClient } };
process.env.SUPABASE_URL = 'http://fake.local';
process.env.SUPABASE_ANON_KEY = 'anon';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service';

const salesAdmin = require('../api/sales-admin');

function addUser({ email, isAdmin = false, permissions = {} }) {
  const id = `00000000-0000-4000-8000-${String(state.users.length + 1).padStart(12, '0')}`;
  const payload = Buffer.from(JSON.stringify({ amr: [{ method: 'oauth' }], app_metadata: { providers: ['google'] } })).toString('base64url');
  const token = `h.${payload}.${id.slice(-4)}`;
  state.users.push({ id, email, token });
  state.tables.user_profiles.push({ user_id: id, email, username: email.split('@')[0], is_admin: isAdmin, full_name: '', permissions: { finance: false, invoice: false, people: false, suppliers: false, ...permissions } });
  return { id, token };
}

async function call({ method = 'GET', token, body, query }) {
  const res = {
    headers: {}, statusCode: null, body: undefined, headersSent: false,
    setHeader(key, value) { this.headers[key] = value; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; this.headersSent = true; return this; }
  };
  await salesAdmin({ method, headers: { authorization: token ? `Bearer ${token}` : '', 'content-type': 'application/json' }, body, query: query || {} }, res);
  return res;
}

const quiet = () => {
  const original = console.error;
  console.error = () => {};
  return () => { console.error = original; };
};

test('quem só tem Financeiro não lê a fila, a conferência nem reenvia (403)', async () => {
  resetDb();
  const finance = addUser({ email: 'fin@x.com', permissions: { finance: true } });
  state.tables.sheet_outbox.push({ id: 1, sale_id: '00000000-0000-4000-8000-0000000000aa', op: 'upsert', status: 'dead', last_error: 'segredo' });
  const restore = quiet();
  try {
    for (const request of [
      { method: 'GET', query: { view: 'sheetQueue' } },
      { method: 'GET', query: { view: 'sheetLog' } },
      { method: 'POST', body: { action: 'resendQueueItem', id: 1 } }
    ]) {
      const res = await call({ ...request, token: finance.token });
      assert.equal(res.statusCode, 403, JSON.stringify(request));
      assert.ok(!JSON.stringify(res.body).includes('segredo'));
    }
  } finally {
    restore();
  }
  assert.equal(state.tables.sheet_outbox.length, 1);
  assert.equal(state.tables.sheet_outbox[0].status, 'dead');
});

test('sem login a resposta é 401', async () => {
  resetDb();
  const restore = quiet();
  try {
    const res = await call({ method: 'GET', query: { view: 'sheetQueue' } });
    assert.equal(res.statusCode, 401);
  } finally {
    restore();
  }
});

test('o administrador lê a fila com o erro e reenvia pelo handler', async () => {
  resetDb();
  const admin = addUser({ email: 'admin@x.com', isAdmin: true });
  const saleId = '00000000-0000-4000-8000-0000000000aa';
  state.tables.sales.push({ id: saleId, address: 'Rua A, 10', sale_date: '2026-03-10', seller_name: 'Ana', sheet_status: 'error', items: [], created_at: '2026-03-10T15:00:00Z' });
  state.tables.sheet_outbox.push({ id: 1, sale_id: saleId, op: 'upsert', status: 'dead', attempts: 5, last_error: 'Planilha ocupada.', payload: {}, created_at: '2026-03-10T15:00:00Z' });
  const list = await call({ method: 'GET', token: admin.token, query: { view: 'sheetQueue' } });
  assert.equal(list.statusCode, 200);
  assert.equal(list.body.items[0].address, 'Rua A, 10');
  assert.equal(list.body.items[0].queue.lastError, 'Planilha ocupada.');
  assert.equal(list.body.dead, 1);
  const resent = await call({ method: 'POST', token: admin.token, body: { action: 'resendQueueItem', id: 1 } });
  assert.equal(resent.statusCode, 200);
  assert.equal(resent.body.resent, true);
  assert.equal(state.tables.sheet_outbox.filter(item => item.status === 'pending').length, 1);
  assert.equal(state.tables.audit_log[0].entity_type, 'sheet_queue');
});

test('Reenviar a venda dá baixa no envio que tinha falhado; excluir a venda também', async () => {
  resetDb();
  const admin = addUser({ email: 'admin@x.com', isAdmin: true });
  const saleId = '00000000-0000-4000-8000-0000000000aa';
  const other = '00000000-0000-4000-8000-0000000000bb';
  const base = { address: 'Rua A, 10', sale_date: '2026-03-10', seller_name: 'Ana', items: [], created_at: '2026-03-10T15:00:00Z', source: 'app' };
  state.tables.sales.push({ id: saleId, ...base, sheet_status: 'error' }, { id: other, ...base, sheet_status: 'error' });
  state.tables.sheet_outbox.push(
    { id: 1, sale_id: saleId, op: 'upsert', status: 'dead', payload: {} },
    { id: 2, sale_id: other, op: 'upsert', status: 'dead', payload: {} }
  );
  const resent = await call({ method: 'POST', token: admin.token, body: { action: 'resyncSale', id: saleId } });
  assert.equal(resent.statusCode, 200);
  assert.equal(state.tables.sheet_outbox.find(item => item.id === 1).status, 'superseded');
  assert.equal(state.tables.sheet_outbox.find(item => item.id === 2).status, 'dead');
  assert.equal((await call({ method: 'GET', token: admin.token, query: { view: 'sheetQueue' } })).body.dead, 1);

  const removed = await call({ method: 'POST', token: admin.token, body: { action: 'deleteSale', id: other } });
  assert.equal(removed.statusCode, 200);
  assert.equal(state.tables.sheet_outbox.find(item => item.id === 2).status, 'superseded');
  assert.equal((await call({ method: 'GET', token: admin.token, query: { view: 'sheetQueue' } })).body.dead, 0);
});
