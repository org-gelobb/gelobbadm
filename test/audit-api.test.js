const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

// ---------- Cliente Supabase falso, em memória (sem rede) ----------
const state = { tables: {}, users: [], failAudit: false, nextId: 1 };

function resetDb() {
  state.tables = { user_profiles: [], people: [], sales_employees: [], sales: [], dashboard_states: [], audit_log: [], products: [], sales_closings: [] };
  state.users = [];
  state.failAudit = false;
  state.nextId = 1;
}

const uid = () => `00000000-0000-4000-8000-${String(state.nextId++).padStart(12, '0')}`;

class Query {
  constructor(table) {
    this.table = table;
    this.op = 'select';
    this.filters = [];
    this.payload = null;
    this.returning = false;
    this.mode = 'many';
    this.opts = {};
  }
  select(columns, opts) {
    if (this.op === 'select') { this.columns = columns; this.opts = opts || {}; } else this.returning = true;
    return this;
  }
  insert(rows) { this.op = 'insert'; this.payload = Array.isArray(rows) ? rows : [rows]; return this; }
  update(fields) { this.op = 'update'; this.payload = fields; return this; }
  delete() { this.op = 'delete'; return this; }
  eq(column, value) { this.filters.push(row => row[column] === value); return this; }
  like(column, pattern) { const prefix = String(pattern).replace(/%$/, ''); this.filters.push(row => String(row[column]).startsWith(prefix)); return this; }
  in(column, values) { this.filters.push(row => values.includes(row[column])); return this; }
  limit() { return this; }
  order() { return this; }
  maybeSingle() { this.mode = 'maybe'; return this; }
  single() { this.mode = 'single'; return this; }
  then(resolve, reject) { return Promise.resolve(this.run()).then(resolve, reject); }

  run() {
    const rows = state.tables[this.table];
    if (!rows) return { data: null, error: { code: '42P01', message: `no table ${this.table}` } };
    if (this.table === 'audit_log' && this.op === 'insert' && state.failAudit) {
      return { data: null, error: { code: '42501', message: 'permission denied for table audit_log' } };
    }
    let matched = rows.filter(row => this.filters.every(filter => filter(row)));
    let result;
    if (this.op === 'insert') {
      const inserted = this.payload.map(row => ({ id: row.id || uid(), ...row }));
      if (this.table === 'people' && inserted.some(row => rows.some(existing => existing.document === row.document))) {
        return { data: null, error: { code: '23505', message: 'duplicate key' } };
      }
      if (this.table === 'sales_employees') {
        if (inserted.some(row => rows.some(existing => existing.person_id === row.person_id))) {
          return { data: null, error: { code: '23505', message: 'duplicate key' } };
        }
        inserted.forEach(row => Object.assign(row, { active: true, session_version: 1 }, row));
      }
      if (this.table === 'people') inserted.forEach(row => Object.assign(row, { archived: false }, row));
      rows.push(...inserted);
      result = this.returning ? inserted : null;
    } else if (this.op === 'update') {
      matched.forEach(row => Object.assign(row, this.payload));
      result = this.returning ? matched : null;
    } else if (this.op === 'delete') {
      state.tables[this.table] = rows.filter(row => !matched.includes(row));
      result = this.returning ? matched : null;
    } else {
      if (this.opts && this.opts.head) return { data: null, count: matched.length, error: null };
      result = matched.map(row => structuredClone(row));
      if (this.table === 'sales_employees' && /person:person_id/.test(this.columns || '')) {
        result = result.map(row => ({ ...row, person: state.tables.people.find(person => person.id === row.person_id) || null }));
      }
    }
    if (this.mode === 'many') return { data: result, error: null };
    const list = result || [];
    if (this.mode === 'single' && list.length !== 1) return { data: null, error: { code: 'PGRST116', message: 'no single row' } };
    return { data: list[0] || null, error: null };
  }
}

const fakeClient = {
  from: table => new Query(table),
  auth: {
    async getUser(token) {
      const user = state.users.find(entry => entry.token === token);
      return user ? { data: { user: { id: user.id, email: user.email } }, error: null } : { data: { user: null }, error: { status: 401, message: 'bad' } };
    },
    admin: {
      async createUser({ email, user_metadata }) {
        const id = uid();
        state.tables.user_profiles.push({
          user_id: id, email, username: (user_metadata && user_metadata.username) || email.split('@')[0], is_admin: false,
          permissions: { finance: false, invoice: false, people: false, suppliers: false }, full_name: ''
        });
        return { data: { user: { id, email } }, error: null };
      },
      async deleteUser(id) {
        state.tables.user_profiles = state.tables.user_profiles.filter(row => row.user_id !== id);
        return { error: null };
      }
    }
  }
};

// @supabase/supabase-js é trocado antes de carregar as APIs (elas desestruturam createClient ao carregar).
const sdkPath = require.resolve('@supabase/supabase-js');
require.cache[sdkPath] = { id: sdkPath, filename: sdkPath, loaded: true, exports: { createClient: () => fakeClient } };
process.env.SUPABASE_URL = 'http://fake.local';
process.env.SUPABASE_ANON_KEY = 'anon';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service';

const { recordAudit, diffFields } = require('../api/_lib/audit');
const salesAdmin = require('../api/sales-admin');
const adminUsers = require('../api/admin-users');
void path;

function googleToken(label) {
  const payload = Buffer.from(JSON.stringify({ amr: [{ method: 'oauth' }], app_metadata: { providers: ['google'] } })).toString('base64url');
  return `h.${payload}.${label}`;
}

function addUser({ email, isAdmin = false, permissions = {} }) {
  const id = uid();
  const token = googleToken(id.slice(-4));
  state.users.push({ id, email, token });
  state.tables.user_profiles.push({
    user_id: id, email, username: email.split('@')[0], is_admin: isAdmin, full_name: '',
    permissions: { finance: false, invoice: false, people: false, suppliers: false, ...permissions }
  });
  return { id, email, token };
}

function addPerson(fields = {}) {
  const person = { id: uid(), name: 'Maria Silva', document: '12345678901', email: '', phone: '', birth_date: null, archived: false, ...fields };
  state.tables.people.push(person);
  return person;
}

async function call(handler, { method = 'POST', token, body, query } = {}) {
  const res = {
    headers: {}, statusCode: null, body: undefined, headersSent: false,
    setHeader(key, value) { this.headers[key] = value; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; this.headersSent = true; return this; }
  };
  const request = {
    method,
    headers: { authorization: token ? `Bearer ${token}` : '', 'content-type': 'application/json' },
    body,
    query: query || {}
  };
  await handler(request, res);
  return res;
}

const silent = () => {
  const original = console.error;
  console.error = () => {};
  return () => { console.error = original; };
};

const rowsOf = () => state.tables.audit_log;

// ---------- recordAudit / diffFields ----------
test('diffFields: só o que mudou, undefined vira null, objetos comparados por valor', () => {
  const changes = diffFields(
    { a: 1, b: 'x', c: undefined, d: { k: 1 }, e: null },
    { a: 2, b: 'x', c: null, d: { k: 1 }, e: undefined, f: 'novo' },
    ['a', 'b', 'c', 'd', 'e', 'f', 'g']
  );
  assert.deepEqual(changes, [{ field: 'a', before: 1, after: 2 }, { field: 'f', before: null, after: 'novo' }]);
});

test('recordAudit: uma chamada = um batch_id, normaliza colunas e ignora entradas falsas', async () => {
  resetDb();
  await recordAudit(fakeClient, { id: 'u1', email: 'a@x.com' }, [
    { entityType: 'person', entityId: 7, personId: 7, label: 'N'.repeat(300), field: 'name', before: 'a', after: 'b' },
    false, null, undefined,
    { entityType: 'person', entityId: 'p', action: 'create', after: { x: 1 } }
  ]);
  const rows = rowsOf();
  assert.equal(rows.length, 2);
  assert.equal(new Set(rows.map(row => row.batch_id)).size, 1);
  assert.match(rows[0].batch_id, /^[0-9a-f-]{36}$/);
  assert.equal(rows[0].entity_id, '7');
  assert.equal(rows[0].person_id, '7');
  assert.equal(rows[0].label.length, 200);
  assert.equal(rows[0].actor_email, 'a@x.com');
  assert.equal(rows[0].area, 'people');
  assert.equal(rows[0].action, 'update');
  assert.equal(rows[1].field, null);
  assert.equal(rows[1].before, null);
  assert.deepEqual(rows[1].meta, {});
});

test('recordAudit: lista vazia não chama o banco; erro do banco ou exceção não propaga', async () => {
  resetDb();
  let calls = 0;
  const spy = { from() { calls += 1; return { insert: async () => ({ error: null }) }; } };
  await recordAudit(spy, null, []);
  await recordAudit(spy, null, [false, null]);
  assert.equal(calls, 0);
  const restore = silent();
  try {
    await recordAudit({ from: () => ({ insert: async () => ({ error: { code: 'x', message: 'boom' } }) }) }, null, { entityType: 'person', entityId: '1' });
    await recordAudit({ from: () => ({ insert: async () => { throw new Error('rede'); } }) }, null, { entityType: 'person', entityId: '1' });
  } finally { restore(); }
  await recordAudit(spy, null, { entityType: 'person', entityId: '1' });
  assert.equal(calls, 1);
});

test('recordAudit: ator ausente vira actor_id null e e-mail vazio; e-mail longo é cortado', async () => {
  resetDb();
  await recordAudit(fakeClient, null, { entityType: 'person', entityId: '1' });
  await recordAudit(fakeClient, { id: 'u', email: 'e'.repeat(400) }, { entityType: 'person', entityId: '1' });
  assert.equal(rowsOf()[0].actor_id, null);
  assert.equal(rowsOf()[0].actor_email, '');
  assert.equal(rowsOf()[1].actor_email.length, 254);
});

// ---------- api/sales-admin.js ----------
test('createPerson grava uma linha person/create com o cadastro e o e-mail de quem criou', async () => {
  resetDb();
  const admin = addUser({ email: 'admin@x.com', isAdmin: true });
  const res = await call(salesAdmin, { token: admin.token, body: { action: 'createPerson', name: 'João Souza', document: '987.654.321-00', email: 'j@x.com', phone: '1199' } });
  assert.equal(res.statusCode, 201);
  assert.equal(rowsOf().length, 1);
  const [row] = rowsOf();
  assert.equal(row.entity_type, 'person');
  assert.equal(row.action, 'create');
  assert.equal(row.entity_id, res.body.person.id);
  assert.equal(row.person_id, res.body.person.id);
  assert.equal(row.label, 'João Souza');
  assert.equal(row.actor_id, admin.id);
  assert.equal(row.actor_email, 'admin@x.com');
  assert.equal(row.after.document, '98765432100');
  assert.equal(row.before, null);
});

test('quem tem só a permissão people cadastra pessoa e fica registrado como ator', async () => {
  resetDb();
  const user = addUser({ email: 'rh@x.com', permissions: { people: true } });
  const res = await call(salesAdmin, { token: user.token, body: { action: 'createPerson', name: 'Ana Lima', document: '52998224725' } });
  assert.equal(res.statusCode, 201);
  assert.equal(rowsOf()[0].actor_email, 'rh@x.com');
});

test('updatePerson: uma linha por campo alterado, nenhuma se nada mudou', async () => {
  resetDb();
  const admin = addUser({ email: 'admin@x.com', isAdmin: true });
  const person = addPerson({ phone: '11' });
  let res = await call(salesAdmin, { token: admin.token, body: { action: 'updatePerson', id: person.id, name: 'Maria S. Silva', phone: '22', email: '' } });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(rowsOf().map(row => [row.field, row.before, row.after]).sort(), [['name', 'Maria Silva', 'Maria S. Silva'], ['phone', '11', '22']]);
  assert.equal(new Set(rowsOf().map(row => row.batch_id)).size, 1);
  assert.ok(rowsOf().every(row => row.entity_type === 'person' && row.entity_id === person.id && row.actor_email === 'admin@x.com'));
  const before = rowsOf().length;
  res = await call(salesAdmin, { token: admin.token, body: { action: 'updatePerson', id: person.id, name: 'Maria S. Silva', phone: '22' } });
  assert.equal(res.statusCode, 200);
  assert.equal(rowsOf().length, before);
});

test('archivePerson: linha da pessoa + linha de acesso quando havia acesso; só a da pessoa sem acesso', async () => {
  resetDb();
  const admin = addUser({ email: 'admin@x.com', isAdmin: true });
  const withAccess = addPerson({ document: '11111111111' });
  state.tables.sales_employees.push({ id: uid(), person_id: withAccess.id, active: true, session_version: 1 });
  const without = addPerson({ document: '22222222222', name: 'Sem Acesso' });
  await call(salesAdmin, { token: admin.token, body: { action: 'archivePerson', id: without.id } });
  assert.deepEqual(rowsOf().map(row => row.entity_type), ['person']);
  assert.equal(rowsOf()[0].field, 'archived');
  assert.equal(rowsOf()[0].before, false);
  assert.equal(rowsOf()[0].after, true);
  resetDb();
  const admin2 = addUser({ email: 'admin@x.com', isAdmin: true });
  const p = addPerson();
  state.tables.sales_employees.push({ id: uid(), person_id: p.id, active: true, session_version: 1 });
  await call(salesAdmin, { token: admin2.token, body: { action: 'archivePerson', id: p.id } });
  assert.deepEqual(rowsOf().map(row => `${row.entity_type}.${row.field}`).sort(), ['app_access.active', 'person.archived']);
  const access = rowsOf().find(row => row.entity_type === 'app_access');
  assert.equal(access.entity_id, p.id);
  assert.equal(access.before, true);
  assert.equal(access.after, false);
});

test('unarchivePerson e deletePerson registram', async () => {
  resetDb();
  const admin = addUser({ email: 'admin@x.com', isAdmin: true });
  const p = addPerson({ archived: true });
  await call(salesAdmin, { token: admin.token, body: { action: 'unarchivePerson', id: p.id } });
  assert.deepEqual([rowsOf()[0].field, rowsOf()[0].before, rowsOf()[0].after], ['archived', true, false]);
  const res = await call(salesAdmin, { token: admin.token, body: { action: 'deletePerson', id: p.id } });
  assert.equal(res.statusCode, 200);
  const last = rowsOf()[1];
  assert.equal(last.action, 'delete');
  assert.equal(last.entity_id, p.id);
  assert.equal(last.before.name, 'Maria Silva');
  assert.equal(last.after, null);
});

test('deletePerson recusada (tem contrato) não grava nada', async () => {
  resetDb();
  const admin = addUser({ email: 'admin@x.com', isAdmin: true });
  const p = addPerson();
  state.tables.dashboard_states.push({ area: 'people', payload: { contracts: [{ id: 'c', personId: p.id }] } });
  const restore = silent();
  const res = await call(salesAdmin, { token: admin.token, body: { action: 'deletePerson', id: p.id } }).finally(restore);
  assert.equal(res.statusCode, 409);
  assert.equal(rowsOf().length, 0);
});

test('grantAccess grava app_access/create sem o PIN em lugar nenhum', async () => {
  resetDb();
  const admin = addUser({ email: 'admin@x.com', isAdmin: true });
  const p = addPerson();
  const res = await call(salesAdmin, { token: admin.token, body: { action: 'grantAccess', personId: p.id, pin: '482913' } });
  assert.equal(res.statusCode, 201);
  assert.equal(rowsOf().length, 1);
  assert.equal(rowsOf()[0].entity_type, 'app_access');
  assert.equal(rowsOf()[0].action, 'create');
  assert.equal(rowsOf()[0].entity_id, p.id);
  const dump = JSON.stringify(rowsOf());
  assert.ok(!dump.includes('482913'));
  assert.ok(!dump.includes('scrypt'));
});

test('updateAccess: redefinir PIN grava "redefinido" e nunca o PIN nem o hash; ativar/desativar grava antes e depois', async () => {
  resetDb();
  const admin = addUser({ email: 'admin@x.com', isAdmin: true });
  const p = addPerson();
  const accessId = uid();
  state.tables.sales_employees.push({ id: accessId, person_id: p.id, active: true, session_version: 1, pin_hash: 'old' });
  let res = await call(salesAdmin, { token: admin.token, body: { action: 'updateAccess', id: accessId, pin: '135790' } });
  assert.equal(res.statusCode, 200);
  assert.equal(rowsOf().length, 1);
  assert.deepEqual([rowsOf()[0].entity_type, rowsOf()[0].entity_id, rowsOf()[0].field, rowsOf()[0].before, rowsOf()[0].after], ['app_access', p.id, 'pin', null, 'redefinido']);
  res = await call(salesAdmin, { token: admin.token, body: { action: 'updateAccess', id: accessId, pin: '246802', active: false } });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(rowsOf().slice(1).map(row => [row.field, row.before, row.after]).sort(), [['active', true, false], ['pin', null, 'redefinido']]);
  // mesma situação (já inativo): não grava linha de active
  const count = rowsOf().length;
  await call(salesAdmin, { token: admin.token, body: { action: 'updateAccess', id: accessId, active: false } });
  assert.equal(rowsOf().length, count);
  const dump = JSON.stringify(rowsOf());
  for (const secret of ['135790', '246802', 'pin_hash', 'scrypt']) assert.ok(!dump.includes(secret), secret);
});

test('quem não é admin não libera acesso nem redefine PIN, e nada é gravado', async () => {
  resetDb();
  const rh = addUser({ email: 'rh@x.com', permissions: { people: true } });
  const p = addPerson();
  const restore = silent();
  try {
    const res = await call(salesAdmin, { token: rh.token, body: { action: 'grantAccess', personId: p.id, pin: '123456' } });
    assert.ok([401, 403].includes(res.statusCode));
    const res2 = await call(salesAdmin, { token: rh.token, body: { action: 'updateAccess', id: uid(), pin: '123456' } });
    assert.ok([401, 403].includes(res2.statusCode));
  } finally { restore(); }
  assert.equal(rowsOf().length, 0);
});

test('falha ao gravar o log não desfaz nem quebra a ação (fica só no log do servidor)', async () => {
  resetDb();
  state.failAudit = true;
  const admin = addUser({ email: 'admin@x.com', isAdmin: true });
  const messages = [];
  const original = console.error;
  console.error = (...args) => messages.push(args.join(' '));
  let res;
  try {
    res = await call(salesAdmin, { token: admin.token, body: { action: 'createPerson', name: 'Fulano Tal', document: '52998224725' } });
  } finally { console.error = original; }
  assert.equal(res.statusCode, 201);
  assert.equal(state.tables.people.length, 1);
  assert.equal(rowsOf().length, 0);
  assert.ok(messages.some(message => message.includes('Audit log write failed')));
});

// ---------- api/admin-users.js ----------
test('admin-users POST cria usuário e grava user/create (e-mail, usuário, permissões)', async () => {
  resetDb();
  const admin = addUser({ email: 'admin@x.com', isAdmin: true });
  const permissions = { finance: true, invoice: false, people: true, suppliers: false };
  const res = await call(adminUsers, { token: admin.token, body: { email: 'Novo@X.com', username: 'novo user', permissions } });
  assert.equal(res.statusCode, 201);
  assert.equal(rowsOf().length, 1);
  const [row] = rowsOf();
  assert.equal(row.entity_type, 'user');
  assert.equal(row.action, 'create');
  assert.equal(row.entity_id, res.body.user.user_id);
  assert.equal(row.label, 'novo user');
  assert.deepEqual(row.after, { email: 'novo@x.com', username: 'novo user', permissions });
  assert.equal(row.actor_email, 'admin@x.com');
  assert.equal(row.actor_id, admin.id);
});

test('admin-users PATCH: grava a mudança de permissão; sem mudança real não grava', async () => {
  resetDb();
  const admin = addUser({ email: 'admin@x.com', isAdmin: true });
  const target = addUser({ email: 'u@x.com', permissions: { finance: true } });
  let res = await call(adminUsers, { method: 'PATCH', token: admin.token, body: { userId: target.id, area: 'people', allowed: true } });
  assert.equal(res.statusCode, 200);
  assert.equal(rowsOf().length, 1);
  assert.deepEqual([rowsOf()[0].entity_type, rowsOf()[0].entity_id, rowsOf()[0].field, rowsOf()[0].before, rowsOf()[0].after], ['user', target.id, 'permissions.people', false, true]);
  assert.equal(rowsOf()[0].meta.email, 'u@x.com');
  res = await call(adminUsers, { method: 'PATCH', token: admin.token, body: { userId: target.id, area: 'people', allowed: true } });
  assert.equal(res.statusCode, 200);
  assert.equal(rowsOf().length, 1);
  await call(adminUsers, { method: 'PATCH', token: admin.token, body: { userId: target.id, area: 'finance', allowed: false } });
  assert.equal(rowsOf().length, 2);
  assert.deepEqual([rowsOf()[1].field, rowsOf()[1].before, rowsOf()[1].after], ['permissions.finance', true, false]);
});

test('admin-users DELETE grava user/delete com o estado anterior', async () => {
  resetDb();
  const admin = addUser({ email: 'admin@x.com', isAdmin: true });
  const target = addUser({ email: 'u@x.com', permissions: { people: true } });
  const res = await call(adminUsers, { method: 'DELETE', token: admin.token, body: { userId: target.id } });
  assert.equal(res.statusCode, 200);
  assert.equal(rowsOf().length, 1);
  assert.equal(rowsOf()[0].action, 'delete');
  assert.equal(rowsOf()[0].entity_id, target.id);
  assert.equal(rowsOf()[0].before.email, 'u@x.com');
  assert.equal(rowsOf()[0].before.permissions.people, true);
  assert.equal(rowsOf()[0].after, null);
});

test('admin-users: não-admin e alvo inválido não gravam nada', async () => {
  resetDb();
  const common = addUser({ email: 'c@x.com', permissions: { people: true } });
  const admin = addUser({ email: 'admin@x.com', isAdmin: true });
  const other = addUser({ email: 'o@x.com' });
  let res = await call(adminUsers, { method: 'PATCH', token: common.token, body: { userId: other.id, area: 'people', allowed: true } });
  assert.equal(res.statusCode, 403);
  res = await call(adminUsers, { method: 'DELETE', token: admin.token, body: { userId: admin.id } });
  assert.equal(res.statusCode, 400);
  res = await call(adminUsers, { method: 'PATCH', token: admin.token, body: { userId: other.id, area: 'x', allowed: true } });
  assert.equal(res.statusCode, 400);
  assert.equal(rowsOf().length, 0);
});

// ---------- archive/unarchive: só registra o que realmente mudou ----------
test('archivePerson: pessoa já arquivada não gera linha de pessoa', async () => {
  resetDb();
  const admin = addUser({ email: 'admin@x.com', isAdmin: true });
  const p = addPerson({ archived: true });
  const res = await call(salesAdmin, { token: admin.token, body: { action: 'archivePerson', id: p.id } });
  assert.equal(res.statusCode, 200);
  assert.equal(rowsOf().length, 0);
});

test('archivePerson: acesso já inativo não gera linha de app_access, mas a pessoa arquivada sim', async () => {
  resetDb();
  const admin = addUser({ email: 'admin@x.com', isAdmin: true });
  const p = addPerson();
  state.tables.sales_employees.push({ id: uid(), person_id: p.id, active: false, session_version: 1 });
  await call(salesAdmin, { token: admin.token, body: { action: 'archivePerson', id: p.id } });
  assert.deepEqual(rowsOf().map(row => `${row.entity_type}.${row.field}`), ['person.archived']);
});

test('archivePerson: pessoa já arquivada com acesso ainda ativo registra só o acesso', async () => {
  resetDb();
  const admin = addUser({ email: 'admin@x.com', isAdmin: true });
  const p = addPerson({ archived: true });
  state.tables.sales_employees.push({ id: uid(), person_id: p.id, active: true, session_version: 1 });
  await call(salesAdmin, { token: admin.token, body: { action: 'archivePerson', id: p.id } });
  assert.deepEqual(rowsOf().map(row => `${row.entity_type}.${row.field}`), ['app_access.active']);
});

test('unarchivePerson: pessoa que não estava arquivada não gera linha', async () => {
  resetDb();
  const admin = addUser({ email: 'admin@x.com', isAdmin: true });
  const p = addPerson({ archived: false });
  const res = await call(salesAdmin, { token: admin.token, body: { action: 'unarchivePerson', id: p.id } });
  assert.equal(res.statusCode, 200);
  assert.equal(rowsOf().length, 0);
});

// ---------- Financeiro (area 'finance') ----------
const productBody = { name: 'Gelo em cubos', unit: 'saco', unitPlural: 'sacos', defaultPrice: 10 };

test('produto: criar, mudar o preço e excluir ficam no histórico do Financeiro, com quem fez', async () => {
  resetDb();
  const user = addUser({ email: 'fin@x.com', isAdmin: true });
  let res = await call(salesAdmin, { token: user.token, body: { action: 'createProduct', ...productBody } });
  assert.equal(res.statusCode, 201);
  const id = res.body.product.id;
  assert.equal(rowsOf().length, 1);
  assert.deepEqual([rowsOf()[0].area, rowsOf()[0].entity_type, rowsOf()[0].action, rowsOf()[0].actor_email], ['finance', 'product', 'create', 'fin@x.com']);
  assert.equal(rowsOf()[0].label, 'Gelo em cubos');

  res = await call(salesAdmin, { token: user.token, body: { action: 'updateProduct', id, defaultPrice: 12.5 } });
  assert.equal(res.statusCode, 200);
  const update = rowsOf()[1];
  assert.deepEqual([update.area, update.field, update.before, update.after], ['finance', 'default_price', 10, 12.5]);
  assert.equal(rowsOf().length, 2);

  res = await call(salesAdmin, { token: user.token, body: { action: 'deleteProduct', id } });
  assert.equal(res.statusCode, 200);
  const removal = rowsOf()[2];
  assert.deepEqual([removal.area, removal.action, removal.before.name], ['finance', 'delete', 'Gelo em cubos']);
});

test('conferência do dia reaberta: grava a exclusão com o que tinha sido conferido', async () => {
  resetDb();
  const user = addUser({ email: 'fin@x.com', permissions: { finance: true } });
  const employeeId = uid();
  state.tables.sales_closings.push({ id: uid(), employee_id: employeeId, closing_date: '2026-12-10', seller_name: 'Carlos', expected_cash: 100, delivered_cash: 90, notes: 'faltou troco' });
  const res = await call(salesAdmin, { token: user.token, body: { action: 'reopenClosing', employeeId, date: '2026-12-10' } });
  assert.equal(res.statusCode, 200);
  assert.equal(rowsOf().length, 1);
  const [row] = rowsOf();
  assert.deepEqual([row.area, row.entity_type, row.action, row.label, row.actor_email], ['finance', 'closing', 'delete', 'Carlos · 10/12/2026', 'fin@x.com']);
  assert.deepEqual(row.before, { expected: 100, delivered: 90, notes: 'faltou troco' });
  // Reabrir um dia que não estava conferido não gera registro.
  await call(salesAdmin, { token: user.token, body: { action: 'reopenClosing', employeeId, date: '2026-12-10' } });
  assert.equal(rowsOf().length, 1);
});
