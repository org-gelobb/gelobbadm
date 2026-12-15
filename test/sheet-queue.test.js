const test = require('node:test');
const assert = require('node:assert/strict');
const { parseFilters, listQueue, listLog, resendItem, PAGE_SIZE } = require('../api/_lib/sheet-queue');

const SALE = '00000000-0000-4000-8000-000000000001';
const SALE2 = '00000000-0000-4000-8000-000000000002';

// Cliente Supabase falso, em memória.
function fakeClient({ outbox = [], sales = [], log = [], entity = false, auditFails = false } = {}) {
  const tables = { sheet_outbox: outbox.map(row => ({ ...(entity ? {} : {}), ...row })), sales: sales.map(row => ({ ...row })), sheet_sync_log: log.map(row => ({ ...row })), audit_log: [] };
  let nextId = 1000;
  class Query {
    constructor(table) { this.table = table; this.op = 'select'; this.filters = []; this.cols = '*'; this.opts = {}; this.range_ = null; this.mode = 'many'; }
    select(cols, opts) { if (this.op === 'select') { this.cols = cols; this.opts = opts || {}; } else this.returning = true; return this; }
    insert(rows) { this.op = 'insert'; this.payload = Array.isArray(rows) ? rows : [rows]; return this; }
    update(fields) { this.op = 'update'; this.payload = fields; return this; }
    eq(c, v) { this.filters.push(r => r[c] === v); return this; }
    neq(c, v) { this.filters.push(r => r[c] !== v); return this; }
    in(c, vs) { this.filters.push(r => vs.includes(r[c])); return this; }
    lt(c, v) { this.filters.push(r => r[c] < v); return this; }
    gte(c, v) { this.filters.push(r => new Date(r[c]) >= new Date(v)); return this; }
    lte(c, v) { this.filters.push(r => new Date(r[c]) <= new Date(v)); return this; }
    order() { return this; }
    limit() { return this; }
    range(from, to) { this.range_ = [from, to]; return this; }
    maybeSingle() { this.mode = 'maybe'; return this; }
    single() { this.mode = 'single'; return this; }
    then(res, rej) { return Promise.resolve(this.run()).then(res, rej); }
    run() {
      if (this.table === 'sheet_outbox' && this.cols === 'entity' && !entity) return { data: null, error: { code: '42703', message: 'column sheet_outbox.entity does not exist' } };
      if (this.table === 'audit_log' && auditFails) return { data: null, error: { message: 'x' } };
      const rows = tables[this.table];
      if (this.op === 'insert') {
        const made = this.payload.map(row => ({ id: ++nextId, status: 'pending', attempts: 0, created_at: new Date().toISOString(), ...row }));
        rows.push(...made);
        return this.mode === 'single' ? { data: made[0], error: null } : { data: made, error: null };
      }
      let matched = rows.filter(r => this.filters.every(f => f(r)));
      if (this.op === 'update') { matched.forEach(r => Object.assign(r, this.payload)); return { data: null, error: null }; }
      if (this.opts.head) return { count: matched.length, error: null };
      matched = matched.slice().sort((a, b) => b.id - a.id);
      if (this.range_) matched = matched.slice(this.range_[0], this.range_[1] + 1);
      if (this.mode === 'maybe' || this.mode === 'single') return { data: matched[0] || null, error: null };
      return { data: matched, error: null };
    }
  }
  return { tables, from: table => new Query(table) };
}

const row = (id, extra = {}) => ({ id, sale_id: SALE, op: 'upsert', status: 'sent', attempts: 1, payload: {}, last_error: null, created_at: '2026-03-10T15:00:00Z', ...extra });
const sale = (id, extra = {}) => ({ id, address: 'Rua A, 10', sale_date: '2026-03-10', seller_name: 'Ana', sheet_status: 'error', ...extra });

test('parseFilters aceita filtros válidos e recusa os inválidos', () => {
  assert.deepEqual(parseFilters({ status: 'dead', type: 'sale', from: '2026-03-01', to: '2026-03-31', offset: '50' }),
    { status: 'dead', type: 'sale', from: '2026-03-01', to: '2026-03-31', offset: 50 });
  assert.throws(() => parseFilters({ status: 'x' }), /Situação/);
  assert.throws(() => parseFilters({ type: 'x' }), /Tipo/);
  assert.throws(() => parseFilters({ from: '10/03/2026' }), /Data/);
  assert.throws(() => parseFilters({ from: '2026-04-01', to: '2026-03-01' }), /depois/);
  assert.equal(parseFilters({ offset: '-5' }).offset, 0);
});

test('listQueue mostra a venda pelo endereço e conta pendentes e falhas', async () => {
  const client = fakeClient({
    sales: [sale(SALE)],
    outbox: [row(1, { status: 'dead', attempts: 5, last_error: 'Planilha ocupada.' }), row(2, { status: 'pending' }), row(3, { status: 'processing' }), row(4, { sale_id: SALE2, op: 'delete', status: 'sent' })]
  });
  const result = await listQueue(client, {});
  assert.equal(result.hasEntity, false);
  assert.equal(result.pending, 2);
  assert.equal(result.dead, 1);
  assert.deepEqual(result.items.map(item => item.id), [4, 3, 2, 1]);
  const dead = result.items.find(item => item.id === 1);
  assert.equal(dead.label, 'Rua A, 10 · 10/03/2026');
  assert.equal(dead.entity, 'sale');
  assert.equal(dead.canResend, true);
  assert.equal(dead.lastError, 'Planilha ocupada.');
  assert.equal(result.items.find(item => item.id === 4).label, 'Venda excluída');
  assert.equal(result.items.find(item => item.id === 4).canResend, false);
});

test('listQueue filtra por situação e período e pagina de 50 em 50', async () => {
  const outbox = Array.from({ length: PAGE_SIZE + 5 }, (_, index) => row(index + 1));
  outbox.push(row(900, { status: 'dead', created_at: '2026-01-05T12:00:00Z' }));
  const client = fakeClient({ sales: [sale(SALE)], outbox });
  const first = await listQueue(client, {});
  assert.equal(first.items.length, PAGE_SIZE);
  assert.equal(first.hasMore, true);
  const second = await listQueue(client, { offset: String(PAGE_SIZE) });
  assert.equal(second.items.length, 6);
  assert.equal(second.hasMore, false);
  const dead = await listQueue(client, { status: 'dead' });
  assert.deepEqual(dead.items.map(item => item.id), [900]);
  const january = await listQueue(client, { from: '2026-01-01', to: '2026-01-31' });
  assert.deepEqual(january.items.map(item => item.id), [900]);
});

test('o dia do filtro vai de 00:00 a 23:59 no horário de Brasília', async () => {
  const client = fakeClient({ outbox: [row(1, { created_at: '2026-03-10T02:30:00Z' }), row(2, { created_at: '2026-03-10T03:30:00Z' }), row(3, { created_at: '2026-03-11T02:59:00Z' }), row(4, { created_at: '2026-03-11T03:00:00Z' })] });
  const result = await listQueue(client, { from: '2026-03-10', to: '2026-03-10' });
  assert.deepEqual(result.items.map(item => item.id).sort(), [2, 3]);
});

test('sem a coluna entity, despesas vêm vazio; com ela, o filtro vale', async () => {
  const noEntity = fakeClient({ outbox: [row(1)] });
  assert.deepEqual((await listQueue(noEntity, { type: 'expenses' })).items, []);
  assert.equal((await listQueue(noEntity, { type: 'sale' })).items.length, 1);
  const withEntity = fakeClient({ entity: true, outbox: [row(1, { entity: 'sale' }), row(2, { entity: 'expenses', sale_id: null, summary: { added: 3, updated: 1, removed: 0 } })] });
  const expenses = await listQueue(withEntity, { type: 'expenses' });
  assert.deepEqual(expenses.items.map(item => [item.id, item.entity, item.label]), [[2, 'expenses', 'Despesas']]);
  assert.deepEqual(expenses.items[0].summary, { added: 3, updated: 1, removed: 0 });
});

test('listLog devolve as correções da conferência com o rótulo da venda', async () => {
  const client = fakeClient({
    sales: [sale(SALE)],
    log: [{ id: 1, created_at: '2026-03-10T10:00:00Z', kind: 'ausente', sale_id: SALE, detail: {} }, { id: 2, created_at: '2026-03-10T10:00:01Z', kind: 'abortado', sale_id: null, detail: { orphans: 30, rows: 40 } }]
  });
  const result = await listLog(client, {});
  assert.deepEqual(result.items.map(item => item.kind), ['abortado', 'ausente']);
  assert.equal(result.items[1].label, 'Rua A, 10 · 10/03/2026');
  assert.equal(result.items[0].label, '');
  assert.deepEqual(result.items[0].detail, { orphans: 30, rows: 40 });
});

test('resendItem cria novo item, marca o antigo como substituído e registra no histórico', async () => {
  const client = fakeClient({ sales: [sale(SALE)], outbox: [row(1, { status: 'dead', attempts: 5, last_error: 'x' })] });
  const result = await resendItem(client, { id: 1 }, { id: 'u1', email: 'admin@x.com' });
  assert.equal(result.status, 200);
  const items = client.tables.sheet_outbox;
  assert.equal(items.find(item => item.id === 1).status, 'superseded');
  const created = items.find(item => item.id === result.body.newItemId);
  assert.equal(created.status, 'pending');
  assert.equal(created.op, 'upsert');
  assert.equal(created.sale_id, SALE);
  assert.equal(client.tables.sales[0].sheet_status, 'pending');
  assert.equal(client.tables.sales[0].sheet_error, null);
  assert.equal(client.tables.audit_log.length, 1);
  assert.equal(client.tables.audit_log[0].entity_type, 'sheet_queue');
  assert.equal(client.tables.audit_log[0].actor_email, 'admin@x.com');
});

test('resendItem refaz uma exclusão com o mesmo payload', async () => {
  const client = fakeClient({ outbox: [row(1, { op: 'delete', status: 'dead', payload: { id: SALE } })] });
  const result = await resendItem(client, { id: 1 }, { id: 'u1', email: 'a@x.com' });
  const created = client.tables.sheet_outbox.find(item => item.id === result.body.newItemId);
  assert.equal(created.op, 'delete');
  assert.deepEqual(created.payload, { id: SALE });
});

test('resendItem recusa item que não falhou, item repetido e venda excluída', async () => {
  const user = { id: 'u1', email: 'a@x.com' };
  const sent = fakeClient({ sales: [sale(SALE)], outbox: [row(1, { status: 'sent' })] });
  await assert.rejects(() => resendItem(sent, { id: 1 }, user), error => error.status === 400);
  const busy = fakeClient({ sales: [sale(SALE)], outbox: [row(1, { status: 'dead' }), row(2, { status: 'pending' })] });
  await assert.rejects(() => resendItem(busy, { id: 1 }, user), error => error.status === 409);
  assert.equal(busy.tables.sheet_outbox.length, 2);
  const missing = fakeClient({});
  await assert.rejects(() => resendItem(missing, { id: 99 }, user), error => error.status === 404);
  await assert.rejects(() => resendItem(missing, { id: 'abc' }, user), error => error.status === 400);
});

test('uma falha ao gravar o histórico não desfaz o reenvio', async () => {
  const client = fakeClient({ sales: [sale(SALE)], outbox: [row(1, { status: 'dead' })], auditFails: true });
  const result = await resendItem(client, { id: 1 }, { id: 'u1', email: 'a@x.com' });
  assert.equal(result.body.resent, true);
});

test('item que falhou de uma venda já excluída é descartado e sai da lista de falhas', async () => {
  const client = fakeClient({ outbox: [row(1, { status: 'dead' })] });
  const result = await resendItem(client, { id: 1 }, { id: 'u1', email: 'a@x.com' });
  assert.deepEqual(result.body, { resent: false, discarded: true });
  assert.equal(client.tables.sheet_outbox.length, 1);
  assert.equal(client.tables.sheet_outbox[0].status, 'superseded');
  assert.equal(client.tables.audit_log[0].after, 'descartado');
  assert.equal((await listQueue(client, {})).dead, 0);
});

test('dois reenvios ao mesmo tempo: só um item fica na fila', async () => {
  const client = fakeClient({ sales: [sale(SALE)], outbox: [row(1, { status: 'dead' })] });
  const user = { id: 'u1', email: 'a@x.com' };
  const results = await Promise.allSettled([resendItem(client, { id: 1 }, user), resendItem(client, { id: 1 }, user)]);
  assert.equal(results.filter(entry => entry.status === 'fulfilled').length, 1);
  assert.equal(results.filter(entry => entry.status === 'rejected' && entry.reason.status === 409).length, 1);
  const open = client.tables.sheet_outbox.filter(item => item.status === 'pending' || item.status === 'processing');
  assert.equal(open.length, 1);
});
