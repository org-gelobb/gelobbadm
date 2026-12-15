const test = require('node:test');
const assert = require('node:assert/strict');
const { runOutbox, failureUpdate, backoffMinutes, MAX_ATTEMPTS } = require('../api/_lib/sheet-outbox');

const gelo = { key: 'gelo-5kg', name: 'Gelo 5 kg', unit: 'saco', unit_plural: 'sacos', sort_order: 10 };
const agua = { key: 'galao-20l', name: 'Galão de água', unit: 'galão', unit_plural: 'galões', sort_order: 20 };
const sale = (id, extra = {}) => ({
  id, sale_date: '2026-03-10', employee_id: null, seller_name: 'Ana', address: `Rua ${id}`,
  items: [{ product_id: 'p1', qty: 2, unit_price: 10, product: gelo }],
  payment: 'pix', payment_text: null, notes: '', total_amount: null,
  created_at: '2026-03-10T15:00:00Z', ...extra
});

// Banco de mentira: guarda a fila na memória e anota o que o worker fez.
function fakeStore({ items, sales }) {
  const state = { queue: items.map(item => ({ attempts: 0, payload: {}, ...item })), sent: [], failed: [], released: [], synced: [], claims: 0 };
  return {
    state,
    async claim(limit) {
      state.claims += 1;
      const batch = state.queue.filter(item => item.status === 'pending' && !item.next_try_at).slice(0, limit);
      batch.forEach(item => { item.status = 'processing'; });
      return batch;
    },
    async loadSales(ids) { return sales.filter(entry => ids.includes(entry.id)); },
    async markSent(list, syncSales) { list.forEach(item => { item.status = 'sent'; state.sent.push(item.id); if (syncSales) state.synced.push(item.sale_id); }); },
    async markFailed(item, update) { Object.assign(item, update); state.failed.push({ id: item.id, update }); },
    async release(list) { list.forEach(item => { item.status = 'pending'; state.released.push(item.id); }); }
  };
}

const okSheet = calls => ({
  async call(action, payload) {
    calls.push({ action, payload });
    if (action === 'upsertMany') return { ok: true, results: payload.sales.map(entry => ({ id: entry.id, ok: true })) };
    if (action === 'deleteMany') return { ok: true, results: payload.items.map(entry => ({ id: entry.id, ok: true })) };
    throw new Error('ação inesperada');
  }
});

test('envia upserts em lote e marca como enviado e sincronizado', async () => {
  const store = fakeStore({
    items: [{ id: 1, sale_id: 'a', op: 'upsert', status: 'pending' }, { id: 2, sale_id: 'b', op: 'upsert', status: 'pending' }],
    sales: [sale('a'), sale('b')]
  });
  const calls = [];
  const result = await runOutbox({ store, sheet: okSheet(calls) });
  assert.deepEqual(result, { claimed: 2, sent: 2, failed: 0, dead: 0 });
  assert.equal(calls.length, 1, 'uma chamada só para as duas vendas');
  assert.equal(calls[0].action, 'upsertMany');
  assert.equal(calls[0].payload.sales[0].rows.length, 1, 'uma linha por item');
  assert.equal(calls[0].payload.sales[0].rows[0].length, 8);
  assert.deepEqual(store.state.synced.sort(), ['a', 'b']);
});

test('venda com vários itens vira uma linha por item, com os dados da venda repetidos', async () => {
  const store = fakeStore({
    items: [{ id: 1, sale_id: 'a', op: 'upsert', status: 'pending' }],
    sales: [sale('a', { notes: 'portaria', items: [
      { product_id: 'p2', qty: 1, unit_price: 15, product: agua },
      { product_id: 'p1', qty: 2, unit_price: 8, product: gelo }
    ] })]
  });
  const calls = [];
  await runOutbox({ store, sheet: okSheet(calls) });
  assert.deepEqual(calls[0].payload.sales[0].rows, [
    ['Rua a', 'Gelo 5 kg', 2, 8, 16, 'PIX', 'Ana', 'portaria'],
    ['Rua a', 'Galão de água', 1, 15, 15, 'PIX', 'Ana', 'portaria']
  ]);
});

test('venda importada só com o total vira a linha "Sem detalhe"', async () => {
  const store = fakeStore({
    items: [{ id: 1, sale_id: 'a', op: 'upsert', status: 'pending' }],
    sales: [sale('a', { items: [], total_amount: 55 })]
  });
  const calls = [];
  await runOutbox({ store, sheet: okSheet(calls) });
  assert.deepEqual(calls[0].payload.sales[0].rows, [['Rua a', 'Sem detalhe', '', '', 55, 'PIX', 'Ana', '']]);
});

test('exclusão vai em lote só com o código da venda', async () => {
  const store = fakeStore({
    items: [{ id: 7, sale_id: 'x', op: 'delete', status: 'pending', payload: { id: 'x' } }],
    sales: []
  });
  const calls = [];
  const result = await runOutbox({ store, sheet: okSheet(calls) });
  assert.equal(result.sent, 1);
  assert.deepEqual(calls[0], { action: 'deleteMany', payload: { items: [{ id: 'x' }] } });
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
    return { ok: true, results: [{ id: 'a', ok: true }, { id: 'b', ok: false, error: 'Dados da venda incompletos.' }] };
  } };
  const result = await runOutbox({ store, sheet });
  assert.equal(result.sent, 1);
  assert.equal(result.failed, 1);
  assert.deepEqual(store.state.sent, [1]);
});

test('acabou o tempo no meio: o que não deu para enviar volta para a fila sem gastar tentativa', async () => {
  const deletes = Array.from({ length: 10 }, (_, index) => ({ id: index + 1, sale_id: `d${index}`, op: 'delete', status: 'pending', payload: { id: `d${index}` } }));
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
