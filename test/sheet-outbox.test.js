const test = require('node:test');
const assert = require('node:assert/strict');
const { runOutbox, failureUpdate, backoffMinutes, MAX_ATTEMPTS } = require('../api/_lib/sheet-outbox');

const sale = (id, extra = {}) => ({
  id, sale_date: '2026-03-10', employee_id: null, seller_name: 'Ana', address: `Rua ${id}`, ice_qty: 2, ice_unit: 10,
  water_qty: 0, water_unit: 0, payment: 'pix', payment_text: null, notes: '', total_amount: null, sheet_tab: null,
  created_at: '2026-03-10T15:00:00Z', ...extra
});

// Banco de mentira: guarda a fila na memória e anota o que o worker fez.
function fakeStore({ items, sales }) {
  const state = { queue: items.map(item => ({ attempts: 0, payload: {}, ...item })), sent: [], failed: [], released: [], tabs: new Map(), claims: 0 };
  return {
    state,
    async claim(limit) {
      state.claims += 1;
      const batch = state.queue.filter(item => item.status === 'pending' && !item.next_try_at).slice(0, limit);
      batch.forEach(item => { item.status = 'processing'; });
      return batch;
    },
    async loadSales(ids) { return sales.filter(entry => ids.includes(entry.id)); },
    async markSent(list, tabs) { list.forEach(item => { item.status = 'sent'; state.sent.push(item.id); }); tabs.forEach((tab, id) => state.tabs.set(id, tab)); },
    async markFailed(item, update) { Object.assign(item, update); state.failed.push({ id: item.id, update }); },
    async release(list) { list.forEach(item => { item.status = 'pending'; state.released.push(item.id); }); }
  };
}

const okSheet = calls => ({
  async call(action, payload) {
    calls.push({ action, payload });
    if (action === 'upsertMany') return { ok: true, results: payload.sales.map(entry => ({ id: entry.id, ok: true, tab: 'Entradas' })) };
    if (action === 'deleteMany') return { ok: true, results: payload.items.map(entry => ({ id: entry.id, ok: true })) };
    throw new Error('ação inesperada');
  }
});

test('envia upserts em lote, registra a aba e marca como enviado', async () => {
  const store = fakeStore({
    items: [{ id: 1, sale_id: 'a', op: 'upsert', status: 'pending' }, { id: 2, sale_id: 'b', op: 'upsert', status: 'pending' }],
    sales: [sale('a'), sale('b')]
  });
  const calls = [];
  const result = await runOutbox({ store, sheet: okSheet(calls) });
  assert.deepEqual(result, { claimed: 2, sent: 2, failed: 0, dead: 0 });
  assert.equal(calls.length, 1, 'uma chamada só para as duas vendas');
  assert.equal(calls[0].action, 'upsertMany');
  assert.equal(calls[0].payload.sales[0].row.length, 10);
  assert.equal(store.state.tabs.get('a'), 'Entradas');
});

test('exclusão vai em lote com id e aba', async () => {
  const store = fakeStore({
    items: [{ id: 7, sale_id: 'x', op: 'delete', status: 'pending', payload: { id: 'x', hintTab: 'Entradas' } }],
    sales: []
  });
  const calls = [];
  const result = await runOutbox({ store, sheet: okSheet(calls) });
  assert.equal(result.sent, 1);
  assert.deepEqual(calls[0], { action: 'deleteMany', payload: { items: [{ id: 'x', hintTab: 'Entradas' }] } });
});

test('venda excluída antes do envio: o upsert é dado como enviado e não vai para a planilha', async () => {
  const store = fakeStore({ items: [{ id: 1, sale_id: 'sumiu', op: 'upsert', status: 'pending' }], sales: [] });
  const calls = [];
  await runOutbox({ store, sheet: okSheet(calls) });
  assert.equal(calls.length, 0);
  assert.deepEqual(store.state.sent, [1]);
});

test('falha na planilha: item volta para a fila com espera crescente e vira dead na última tentativa', async () => {
  const now = new Date('2026-03-10T12:00:00Z');
  const store = fakeStore({ items: [{ id: 1, sale_id: 'a', op: 'upsert', status: 'pending', attempts: 0 }], sales: [sale('a')] });
  const sheet = { async call() { throw new Error('A planilha demorou para responder.'); } };
  const first = await runOutbox({ store, sheet, now: () => now });
  assert.deepEqual(first, { claimed: 1, sent: 0, failed: 1, dead: 0 });
  const update = store.state.failed[0].update;
  assert.equal(update.status, 'pending');
  assert.equal(update.attempts, 1);
  assert.equal(update.next_try_at, new Date(now.getTime() + 60000).toISOString());
  assert.match(update.last_error, /demorou/);

  const last = failureUpdate({ attempts: MAX_ATTEMPTS - 1 }, 'x', now);
  assert.equal(last.status, 'dead');
  assert.deepEqual([1, 2, 3, 4, 5].map(backoffMinutes), [1, 5, 30, 120, 120]);
});

test('erro de uma venda do lote não derruba as outras', async () => {
  const store = fakeStore({
    items: [{ id: 1, sale_id: 'a', op: 'upsert', status: 'pending' }, { id: 2, sale_id: 'b', op: 'upsert', status: 'pending' }],
    sales: [sale('a'), sale('b')]
  });
  const sheet = { async call(action, payload) {
    return { ok: true, results: [{ id: 'a', ok: true, tab: 'Entradas' }, { id: 'b', ok: false, error: 'Dados da venda incompletos.' }] };
  } };
  const result = await runOutbox({ store, sheet });
  assert.equal(result.sent, 1);
  assert.equal(result.failed, 1);
  assert.deepEqual(store.state.sent, [1]);
});

test('Apps Script antigo (sem upsertMany): cai para um upsert por venda', async () => {
  const store = fakeStore({
    items: [{ id: 1, sale_id: 'a', op: 'upsert', status: 'pending' }, { id: 2, sale_id: 'b', op: 'delete', status: 'pending', payload: { id: 'b', hintTab: '' } }],
    sales: [sale('a')]
  });
  const calls = [];
  const sheet = { async call(action, payload) {
    calls.push(action);
    if (action.endsWith('Many')) throw new Error('Ação desconhecida.');
    return { ok: true, tab: 'SAÍDA - MAR26' };
  } };
  const result = await runOutbox({ store, sheet });
  assert.equal(result.sent, 2);
  assert.deepEqual(calls.sort(), ['delete', 'deleteMany', 'upsert', 'upsertMany']);
  assert.equal(store.state.tabs.get('a'), 'SAÍDA - MAR26');
});

test('acabou o tempo no meio: o que não deu para enviar volta para a fila sem gastar tentativa', async () => {
  const deletes = Array.from({ length: 10 }, (_, index) => ({ id: index + 1, sale_id: `d${index}`, op: 'delete', status: 'pending', payload: { id: `d${index}`, hintTab: '' } }));
  const upserts = Array.from({ length: 10 }, (_, index) => ({ id: index + 100, sale_id: `u${index}`, op: 'upsert', status: 'pending' }));
  const store = fakeStore({ items: [...deletes, ...upserts], sales: upserts.map(item => sale(item.sale_id)) });
  let clock = 0;
  const sheet = { async call(action, payload) { clock += 30000; return okSheet([]).call(action, payload); } };
  const result = await runOutbox({ store, sheet, now: () => new Date(clock), budgetMs: 20000 });
  assert.equal(result.sent, 10, 'só as exclusões couberam no tempo');
  assert.deepEqual(store.state.released.sort((a, b) => a - b), upserts.map(item => item.id));
  assert.equal(store.state.failed.length, 0);
});

test('lotes de 100: 250 vendas viram 3 chamadas', async () => {
  const items = Array.from({ length: 250 }, (_, index) => ({ id: index + 1, sale_id: `s${index}`, op: 'upsert', status: 'pending' }));
  const store = fakeStore({ items, sales: items.map(item => sale(item.sale_id)) });
  const calls = [];
  const result = await runOutbox({ store, sheet: okSheet(calls) });
  assert.equal(result.sent, 250);
  assert.deepEqual(calls.map(call => call.payload.sales.length), [100, 100, 50]);
});
