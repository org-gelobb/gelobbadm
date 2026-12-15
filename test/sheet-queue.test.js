const test = require('node:test');
const assert = require('node:assert/strict');
const { parseSaleFilters, parseLogFilters, listQueue, listExpenseQueue, listLog, resendItem, expensesStatus, PAGE_SIZE } = require('../api/_lib/sheet-queue');

const SALE = '00000000-0000-4000-8000-000000000001';
const SALE2 = '00000000-0000-4000-8000-000000000002';

// Cliente Supabase falso, em memória.
function fakeClient({ outbox = [], sales = [], log = [], entity = false, auditFails = false } = {}) {
  const tables = { sheet_outbox: outbox.map(row => ({ ...row })), sales: sales.map(row => ({ ...row })), sheet_sync_log: log.map(row => ({ ...row })), sales_employees: [], audit_log: [] };
  let nextId = 1000;
  class Query {
    constructor(table) { this.table = table; this.op = 'select'; this.filters = []; this.cols = '*'; this.opts = {}; this.range_ = null; this.mode = 'many'; }
    select(cols, opts) { if (this.op === 'select') { this.cols = cols; this.opts = opts || {}; } else this.returning = true; return this; }
    insert(rows) { this.op = 'insert'; this.payload = Array.isArray(rows) ? rows : [rows]; return this; }
    update(fields) { this.op = 'update'; this.payload = fields; return this; }
    eq(c, v) { this.filters.push(r => r[c] === v); return this; }
    neq(c, v) { this.filters.push(r => r[c] !== v); return this; }
    in(c, vs) { this.filters.push(r => vs.includes(r[c])); return this; }
    or(expression) {
      // "address.ilike.%x%,seller_name.ilike.%x%": basta o texto entre os % de cada parte.
      const parts = String(expression).split(',').map(part => { const [column, , pattern] = [part.split('.')[0], 'ilike', part.slice(part.indexOf('.ilike.') + 7)]; return [column, pattern.replace(/%/g, '').toLowerCase()]; });
      this.filters.push(r => parts.some(([column, text]) => String(r[column] || '').toLowerCase().includes(text)));
      return this;
    }
    lt(c, v) { this.filters.push(r => r[c] < v); return this; }
    gte(c, v) { this.filters.push(r => new Date(r[c]) >= new Date(v)); return this; }
    lte(c, v) { this.filters.push(r => new Date(r[c]) <= new Date(v)); return this; }
    order(column, opts) { (this.orders = this.orders || []).push([column, !(opts && opts.ascending === false)]); return this; }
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
      const orders = this.orders && this.orders.length ? this.orders : [['id', false]];
      matched = matched.slice().sort((a, b) => {
        for (const [column, ascending] of orders) {
          if (a[column] === b[column]) continue;
          return (a[column] > b[column] ? 1 : -1) * (ascending ? 1 : -1);
        }
        return 0;
      });
      if (this.range_) matched = matched.slice(this.range_[0], this.range_[1] + 1);
      if (this.mode === 'maybe' || this.mode === 'single') return { data: matched[0] || null, error: null };
      return { data: matched, error: null };
    }
  }
  return { tables, from: table => new Query(table) };
}

const row = (id, extra = {}) => ({ id, sale_id: SALE, op: 'upsert', status: 'sent', attempts: 1, payload: {}, last_error: null, created_at: '2026-03-10T15:00:00Z', ...extra });
const sale = (id, extra = {}) => ({ id, address: 'Rua A, 10', sale_date: '2026-03-10', seller_name: 'Ana', sheet_status: 'error', ...extra });

test('parseSaleFilters aceita filtros válidos, limpa a busca e recusa os inválidos', () => {
  assert.deepEqual(parseSaleFilters({ status: 'error', from: '2026-03-01', to: '2026-03-31', offset: '50', q: 'Rua A' }),
    { status: 'error', search: 'Rua A', from: '2026-03-01', to: '2026-03-31', offset: 50 });
  assert.throws(() => parseSaleFilters({ status: 'dead' }), /Situação/);
  assert.throws(() => parseSaleFilters({ from: '10/03/2026' }), /Data/);
  // Formato certo, data que não existe: 400 em vez de erro do banco.
  assert.throws(() => parseSaleFilters({ from: '2026-02-31' }), error => error.status === 400);
  assert.throws(() => parseLogFilters({ to: '2026-13-45' }), error => error.status === 400);
  assert.throws(() => parseSaleFilters({ from: '2026-04-01', to: '2026-03-01' }), /depois/);
  assert.equal(parseSaleFilters({ offset: '-5' }).offset, 0);
  // Vírgula, parênteses, aspas e curingas não entram no filtro "or" do PostgREST.
  assert.equal(parseSaleFilters({ q: 'a,b(c)"d%e*f_g:h' }).search, 'a b c d e f g h');
  assert.equal(parseSaleFilters({ q: 'x'.repeat(200) }).search.length, 60);
  assert.deepEqual(parseLogFilters({ from: '2026-03-01', offset: '10' }), { from: '2026-03-01', to: '', offset: 10 });
});

test('listQueue lista vendas de todas as datas, com a situação do backup e os dados da fila', async () => {
  const client = fakeClient({
    sales: [
      sale(SALE, { sheet_status: 'error', sheet_error: 'Planilha ocupada.' }),
      sale(SALE2, { sale_date: '2020-01-15', sheet_status: 'synced', sheet_error: null, address: 'Rua Velha, 1' }),
      sale('00000000-0000-4000-8000-000000000003', { sale_date: '2026-03-12', sheet_status: 'pending', sheet_error: null, address: 'Rua C, 3' })
    ],
    outbox: [
      row(1, { status: 'dead', attempts: 5, last_error: 'Planilha ocupada.' }),
      row(2, { sale_id: '00000000-0000-4000-8000-000000000003', status: 'pending', attempts: 1, next_try_at: '2026-03-12T10:05:00Z' })
    ]
  });
  const result = await listQueue(client, {});
  // Mais novas primeiro; a venda antiga continua na lista mesmo sem nenhum item na fila.
  assert.deepEqual(result.items.map(item => item.address), ['Rua C, 3', 'Rua A, 10', 'Rua Velha, 1']);
  assert.equal(result.pending, 1);
  assert.equal(result.dead, 1);
  const error = result.items.find(item => item.id === SALE);
  assert.equal(error.sheetStatus, 'error');
  assert.deepEqual(error.queue, { status: 'dead', attempts: 5, nextTryAt: null, lastError: 'Planilha ocupada.' });
  assert.equal(error.canEdit, true);
  const queued = result.items.find(item => item.address === 'Rua C, 3');
  assert.equal(queued.queue.attempts, 1);
  assert.equal(queued.queue.nextTryAt, '2026-03-12T10:05:00Z');
  assert.equal(result.items.find(item => item.id === SALE2).queue, null);
  assert.equal(result.hasMore, false);
});

test('listQueue pagina de 50 em 50 e a paginação respeita o filtro', async () => {
  const many = Array.from({ length: PAGE_SIZE + 5 }, (_, index) => sale(`00000000-0000-4000-8000-${String(index + 100).padStart(12, '0')}`, {
    sale_date: `2026-02-${String((index % 28) + 1).padStart(2, '0')}`, created_at: `2026-03-10T15:${String(index % 60).padStart(2, '0')}:00Z`, sheet_status: 'synced', address: `Rua ${index}`
  }));
  const client = fakeClient({ sales: [...many, sale(SALE, { sale_date: '2025-05-05', sheet_status: 'error' })] });
  const first = await listQueue(client, {});
  assert.equal(first.items.length, PAGE_SIZE);
  assert.equal(first.hasMore, true);
  const second = await listQueue(client, { offset: String(PAGE_SIZE) });
  assert.equal(second.items.length, 6);
  assert.equal(second.hasMore, false);
  const errors = await listQueue(client, { status: 'error' });
  assert.deepEqual(errors.items.map(item => item.id), [SALE]);
  const may = await listQueue(client, { from: '2025-05-01', to: '2025-05-31' });
  assert.deepEqual(may.items.map(item => item.id), [SALE]);
});

test('listQueue busca por endereço ou funcionário e marca importadas como não editáveis', async () => {
  const client = fakeClient({
    sales: [
      sale(SALE, { address: 'Rua das Flores, 10', seller_name: 'Ana' }),
      sale(SALE2, { address: 'Av. Brasil, 20', seller_name: 'Bruno', source: 'import' })
    ]
  });
  assert.deepEqual((await listQueue(client, { q: 'flores' })).items.map(item => item.id), [SALE]);
  assert.deepEqual((await listQueue(client, { q: 'bruno' })).items.map(item => item.id), [SALE2]);
  const all = await listQueue(client, {});
  assert.equal(all.items.find(item => item.id === SALE2).canEdit, false);
  assert.equal(all.items.find(item => item.id === SALE).canEdit, true);
});

test('remoções que falharam aparecem só na primeira página, com Reenviar', async () => {
  const client = fakeClient({
    sales: [sale(SALE, { sheet_status: 'synced' })],
    outbox: [row(1, { op: 'delete', sale_id: SALE2, status: 'dead', attempts: 5, last_error: 'Sem acesso à planilha.', payload: { id: SALE2 } }), row(2, { op: 'delete', sale_id: SALE, status: 'sent' })]
  });
  const first = await listQueue(client, {});
  assert.equal(first.removals.length, 1);
  assert.deepEqual(first.removals[0], { id: 1, saleId: SALE2, label: `Venda excluída (${SALE2.slice(0, 8)})`, attempts: 5, lastError: 'Sem acesso à planilha.', createdAt: '2026-03-10T15:00:00Z', canResend: true });
  assert.equal(first.removalsTotal, 1);
  assert.deepEqual((await listQueue(client, { offset: '50' })).removals, []);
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

test('vendas gravadas juntas (mesmo created_at e data) saem em ordem estável pelo id', async () => {
  const same = { sale_date: '2026-03-10', created_at: '2026-03-10T15:00:00Z', sheet_status: 'synced' };
  const client = fakeClient({ sales: ['c', 'a', 'b'].map(letter => sale(`00000000-0000-4000-8000-00000000000${letter === 'a' ? 1 : letter === 'b' ? 2 : 3}`, { ...same, address: letter })) });
  const result = await listQueue(client, {});
  // id decrescente como último critério: sempre a mesma ordem, página após página.
  assert.deepEqual(result.items.map(item => item.address), ['c', 'b', 'a']);
});

// ---------- Despesas na planilha (issue #66) ----------
const exp = (id, extra = {}) => ({ id, entity: 'expenses', sale_id: null, op: 'upsert', status: 'sent', attempts: 0, last_error: null, sent_at: null, next_try_at: null, summary: null, created_at: '2026-03-10T15:00:00Z', ...extra });

test('despesas: sem nenhum envio ainda', async () => {
  const status = await expensesStatus(fakeClient({}));
  assert.deepEqual([status.available, status.status, status.failed, status.canResend, status.summary, status.sentAt, status.itemId], [true, 'never', false, false, null, null, null]);
});

test('despesas: o último envio concluído traz o resumo e a hora', async () => {
  const client = fakeClient({ outbox: [exp(1, { sent_at: '2026-03-10T15:01:00Z', summary: { added: 3, updated: 1, removed: 2, total: 40 } }), exp(2, { status: 'sent', sent_at: '2026-03-11T09:00:00Z', summary: { added: 0, updated: 4, removed: 0, total: 40, extra: 'x' } })] });
  const status = await expensesStatus(client);
  assert.equal(status.status, 'sent');
  assert.equal(status.itemId, 2);
  assert.equal(status.sentAt, '2026-03-11T09:00:00Z');
  assert.deepEqual(status.summary, { added: 0, updated: 4, removed: 0, total: 40, skipped: 0 }, 'só os números conhecidos');
  assert.equal(status.canResend, false);
});

test('despesas: envio pendente mostra a próxima tentativa e guarda o resumo do último envio que deu certo', async () => {
  const client = fakeClient({ outbox: [exp(1, { sent_at: '2026-03-10T15:01:00Z', summary: { added: 1, updated: 0, removed: 0, total: 9 } }), exp(2, { status: 'pending', attempts: 1, next_try_at: '2026-03-11T09:05:00Z', last_error: 'Planilha ocupada.' })] });
  const status = await expensesStatus(client);
  assert.equal(status.status, 'pending');
  assert.equal(status.nextTryAt, '2026-03-11T09:05:00Z');
  assert.equal(status.attempts, 1);
  assert.deepEqual(status.summary, { added: 1, updated: 0, removed: 0, total: 9, skipped: 0 });
  assert.equal(status.sentAt, '2026-03-10T15:01:00Z');
  assert.equal(status.failed, false);
});

test('despesas: falha vale até um envio mais novo dar certo; itens substituídos não contam', async () => {
  const client = fakeClient({ outbox: [exp(1, { status: 'dead', attempts: 5, last_error: 'Erro' }), exp(2, { status: 'superseded' })] });
  const dead = await expensesStatus(client);
  assert.deepEqual([dead.status, dead.failed, dead.canResend, dead.itemId, dead.lastError], ['dead', true, true, 1, 'Erro']);
  client.tables.sheet_outbox.push(exp(3, { status: 'sent', sent_at: '2026-03-12T10:00:00Z' }));
  const fixed = await expensesStatus(client);
  assert.deepEqual([fixed.status, fixed.failed], ['sent', false]);
});

test('despesas: sem permissão de ver o erro, o texto não sai', async () => {
  const client = fakeClient({ outbox: [exp(1, { status: 'dead', last_error: 'Senha 1a2b3c' })] });
  assert.equal((await expensesStatus(client, { includeError: false })).lastError, '');
  assert.equal((await expensesStatus(client, { includeError: false })).failed, true);
});

test('despesas: vendas não entram no estado das despesas', async () => {
  const client = fakeClient({ outbox: [row(1, { status: 'dead', last_error: 'da venda' })] });
  assert.equal((await expensesStatus(client)).status, 'never');
});

test('despesas: antes da migração (sem a coluna entity) a tela fica sem o bloco, sem erro', async () => {
  const client = { from: () => { const q = { select: () => q, eq: () => q, in: () => q, order: () => q, limit: () => Promise.resolve({ data: null, error: { code: '42703', message: 'column sheet_outbox.entity does not exist' } }) }; return q; } };
  assert.deepEqual(await expensesStatus(client), { available: false, status: 'never', failed: false });
  const other = { from: () => { const q = { select: () => q, eq: () => q, in: () => q, order: () => q, limit: () => Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }) }; return q; } };
  await assert.rejects(() => expensesStatus(other), error => error.code === '57014');
});

// ---------- Aba Despesas: uma linha por despesa ----------
const { snapshotRows, combineExpenses } = require('../api/_lib/expenses');
const finance = { datasets: { expenses: [
  { id: 'e1', date: '2026-03-10', description: 'Luz', category: 'Contas', amount: 10, source: 'manual' },
  { id: 'e2', date: '2026-03-12', description: 'Gasolina', category: 'Combustível', amount: 80, payee: 'Posto', source: 'manual' }
] } };
const hashesOf = () => Object.fromEntries(snapshotRows(combineExpenses({ finance })).map(row => [row.id, row.hash]));
function expenseClient(outbox) {
  const base = fakeClient({ outbox });
  return { tables: base.tables, from: table => {
    if (table === 'dashboard_states') {
      let area;
      const q = { select: () => q, eq: (_, value) => { area = value; return q; }, maybeSingle: () => Promise.resolve({ data: area === 'finance' ? { payload: finance } : null, error: null }) };
      return q;
    }
    if (table === 'bill_reminders') {
      const q = { select: () => q, order: () => q, range: () => Promise.resolve({ data: [], error: null }) };
      return q;
    }
    return base.from(table);
  } };
}

test('lista de despesas: mais novas primeiro, com a situação comparada ao último envio', async () => {
  const hashes = hashesOf();
  const client = expenseClient([exp(1, { sent_at: '2026-03-10T15:00:00Z', summary: { total: 1, hashes: { e1: hashes.e1 } } }), exp(2, { status: 'pending' })]);
  const result = await listExpenseQueue(client, {});
  assert.deepEqual(result.items.map(item => [item.id, item.status]), [['e2', 'pending'], ['e1', 'synced']]);
  assert.equal(result.items[0].origin, 'Lançamento');
  assert.equal(result.expenses.status, 'pending');
  assert.equal(result.expenses.summary.hashes, undefined, 'os hashes não vão ao navegador');
});

test('lista de despesas: envio com falha marca o que falta como erro; filtros e situação inválida', async () => {
  const hashes = hashesOf();
  const client = expenseClient([exp(1, { sent_at: '2026-03-10T15:00:00Z', summary: { hashes: { e1: hashes.e1 } } }), exp(2, { status: 'dead', attempts: 5 })]);
  assert.deepEqual((await listExpenseQueue(client, { status: 'error' })).items.map(item => item.id), ['e2']);
  assert.deepEqual((await listExpenseQueue(client, { q: 'POSTO' })).items.map(item => item.id), ['e2']);
  assert.deepEqual((await listExpenseQueue(client, { to: '2026-03-11' })).items.map(item => item.id), ['e1']);
  await assert.rejects(() => listExpenseQueue(client, { status: 'skipped' }), error => error.status === 400);
});

test('lista de despesas: envio antigo sem hashes guardados conta como enviado', async () => {
  const client = expenseClient([exp(1, { sent_at: '2026-03-10T15:00:00Z', summary: { total: 2 } })]);
  assert.ok((await listExpenseQueue(client, {})).items.every(item => item.status === 'synced'));
});
