const test = require('node:test');
const assert = require('node:assert/strict');
const { runOutbox, syncExpenses, EXPENSES_BATCH, MAX_ATTEMPTS } = require('../api/_lib/sheet-outbox');

const row = (id, description, extra = {}) => ({ id, date: '2026-03-10', row: [description, 'Contas', 'PIX', 100, 'Cemig', '', '', 'Aviso de conta'], hash: `h-${description}`, ...extra });

// Banco de mentira: guarda a fila na memória e anota o que o worker fez.
function fakeStore({ items, expenses = [] }) {
  const state = { queue: items.map(item => ({ attempts: 0, payload: {}, entity: 'expenses', op: 'upsert', ...item })), sent: [], failed: [], released: [], superseded: [], logs: [], summaries: [], loads: 0 };
  return {
    state,
    async claim(limit) {
      const batch = state.queue.filter(item => item.status === 'pending' && !item.next_try_at).slice(0, limit);
      batch.forEach(item => { item.status = 'processing'; });
      return batch;
    },
    async loadSales() { return []; },
    async loadExpenses() { state.loads += 1; return typeof expenses === 'function' ? expenses() : expenses; },
    async supersede(list) { list.forEach(item => { item.status = 'superseded'; state.superseded.push(item.id); }); },
    async logSync(entries) { state.logs.push(...entries); },
    async markSent(list, syncSales, summary) { list.forEach(item => { item.status = 'sent'; state.sent.push(item.id); if (summary) state.summaries.push(summary); }); },
    async markFailed(item, update) { Object.assign(item, update); state.failed.push({ id: item.id, update }); },
    async release(list) { list.forEach(item => { item.status = 'pending'; item.next_try_at = 'depois'; state.released.push(item.id); }); }
  };
}

// Planilha de mentira com a aba Despesas: id → { hash, duplicate }.
function fakeSheet(initial = {}, { failOn } = {}) {
  const rows = new Map(Object.entries(initial).map(([id, value]) => [id, typeof value === 'string' ? { id, hash: value, duplicate: false } : { id, ...value }]));
  const calls = [];
  return {
    rows,
    calls,
    async call(action, payload) {
      calls.push({ action, payload });
      if (failOn === action) throw new Error('Planilha ocupada.');
      if (action === 'listExpenses') return { ok: true, rows: [...rows.values()], legacyRows: 0 };
      if (action === 'upsertExpenses') {
        payload.entries.forEach(entry => rows.set(entry.id, { id: entry.id, hash: entry.hash, duplicate: false }));
        return { ok: true, results: payload.entries.map(entry => ({ id: entry.id, ok: true })) };
      }
      if (action === 'deleteExpenses') {
        payload.ids.forEach(id => rows.delete(id));
        return { ok: true, results: payload.ids.map(id => ({ id, ok: true })) };
      }
      throw new Error(`ação inesperada: ${action}`);
    }
  };
}

const actions = sheet => sheet.calls.map(call => call.action);

test('primeira vez: a aba está vazia e todas as despesas entram, em lotes de 300', async () => {
  const expenses = Array.from({ length: EXPENSES_BATCH + 50 }, (_, index) => row(`e${index}`, `Despesa ${index}`));
  const store = fakeStore({ items: [{ id: 1, status: 'pending' }], expenses });
  const sheet = fakeSheet();
  const result = await runOutbox({ store, sheet });
  assert.deepEqual(result, { claimed: 1, sent: 1, failed: 0, dead: 0 });
  assert.deepEqual(actions(sheet), ['listExpenses', 'upsertExpenses', 'upsertExpenses']);
  assert.deepEqual(sheet.calls.slice(1).map(call => call.payload.entries.length), [EXPENSES_BATCH, 50]);
  assert.deepEqual(store.state.summaries, [{ added: EXPENSES_BATCH + 50, updated: 0, removed: 0, total: EXPENSES_BATCH + 50 }]);
  assert.equal(sheet.rows.size, EXPENSES_BATCH + 50);
  assert.deepEqual(sheet.calls[1].payload.entries[0], { id: 'e0', date: '2026-03-10', row: expenses[0].row, hash: 'h-Despesa 0' });
});

test('só a diferença: nova, alterada e sobrando; o que já está igual não é enviado', async () => {
  const store = fakeStore({ items: [{ id: 1, status: 'pending' }], expenses: [row('a', 'Igual'), row('b', 'Mudou'), row('c', 'Nova')] });
  const sheet = fakeSheet({ a: 'h-Igual', b: 'h-antigo', z: 'h-Sobra' });
  await runOutbox({ store, sheet });
  assert.deepEqual(actions(sheet), ['listExpenses', 'upsertExpenses', 'deleteExpenses']);
  assert.deepEqual(sheet.calls[1].payload.entries.map(entry => entry.id), ['c', 'b']);
  assert.deepEqual(sheet.calls[2].payload.ids, ['z']);
  assert.deepEqual(store.state.summaries, [{ added: 1, updated: 1, removed: 1, total: 3 }]);
  assert.deepEqual([...sheet.rows.keys()].sort(), ['a', 'b', 'c']);
});

test('planilha já igual: só lê e marca como enviado, sem gravar', async () => {
  const store = fakeStore({ items: [{ id: 1, status: 'pending' }], expenses: [row('a', 'Igual')] });
  const sheet = fakeSheet({ a: 'h-Igual' });
  await runOutbox({ store, sheet });
  assert.deepEqual(actions(sheet), ['listExpenses']);
  assert.deepEqual(store.state.summaries, [{ added: 0, updated: 0, removed: 0, total: 1 }]);
});

test('linha repetida do mesmo ID na planilha é reenviada para o Apps Script limpar', async () => {
  const store = fakeStore({ items: [{ id: 1, status: 'pending' }], expenses: [row('a', 'Igual')] });
  const sheet = fakeSheet({ a: { hash: 'h-Igual', duplicate: true } });
  await runOutbox({ store, sheet });
  assert.deepEqual(actions(sheet), ['listExpenses', 'upsertExpenses']);
  assert.equal(store.state.summaries[0].updated, 1);
});

test('lista de despesas vazia apaga o que o app mandou antes (a planilha acompanha o painel)', async () => {
  const store = fakeStore({ items: [{ id: 1, status: 'pending' }], expenses: [] });
  const sheet = fakeSheet({ a: 'h1', b: 'h2' });
  await runOutbox({ store, sheet });
  assert.deepEqual(actions(sheet), ['listExpenses', 'deleteExpenses']);
  assert.deepEqual(sheet.calls[1].payload.ids, ['a', 'b']);
  assert.equal(sheet.rows.size, 0);
});

test('trava: se quase tudo na planilha é desconhecido (planilha errada), nada é apagado e o envio avisa', async () => {
  const unknown = Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`x${index}`, `h${index}`]));
  const store = fakeStore({ items: [{ id: 1, status: 'pending', payload: { reason: 'daily' } }], expenses: [row('a', 'Nova')] });
  const sheet = fakeSheet(unknown);
  await runOutbox({ store, sheet });
  assert.ok(!actions(sheet).includes('deleteExpenses'));
  assert.equal(sheet.rows.size, 31, 'as linhas desconhecidas continuam lá');
  assert.deepEqual(store.state.summaries[0], { added: 1, updated: 0, removed: 0, total: 1, skipped: 30 }, 'a trava aparece no resumo');
  assert.deepEqual(store.state.logs.map(log => log.kind), ['despesas_ausente', 'despesas_abortado']);
  assert.deepEqual(store.state.logs[1].detail, { orphans: 30, rows: 30 });
});

test('abaixo de 20 linhas ou com poucas sobrando, a trava não impede a limpeza', async () => {
  const store = fakeStore({ items: [{ id: 1, status: 'pending' }], expenses: [row('a', 'A')] });
  const sheet = fakeSheet({ a: 'h-A', x1: 'h', x2: 'h', x3: 'h' });
  await runOutbox({ store, sheet });
  assert.deepEqual([...sheet.rows.keys()], ['a']);
});

test('conferência diária: registra o que precisou corrigir; envio normal não registra', async () => {
  const daily = fakeStore({ items: [{ id: 1, status: 'pending', payload: { reason: 'daily' } }], expenses: [row('a', 'Igual'), row('b', 'Mudou'), row('c', 'Nova'), row('d', 'Nova 2')] });
  await runOutbox({ store: daily, sheet: fakeSheet({ a: 'h-Igual', b: 'h-antigo', z: 'h-Sobra' }) });
  assert.deepEqual(daily.state.logs, [
    { kind: 'despesas_ausente', detail: { count: 2 } }, { kind: 'despesas_diferente', detail: { count: 1 } }, { kind: 'despesas_sobrando', detail: { count: 1 } }
  ]);
  const normal = fakeStore({ items: [{ id: 1, status: 'pending' }], expenses: [row('c', 'Nova')] });
  await runOutbox({ store: normal, sheet: fakeSheet() });
  assert.deepEqual(normal.state.logs, []);
  const clean = fakeStore({ items: [{ id: 1, status: 'pending', payload: { reason: 'daily' } }], expenses: [row('a', 'Igual')] });
  await runOutbox({ store: clean, sheet: fakeSheet({ a: 'h-Igual' }) });
  assert.deepEqual(clean.state.logs, [], 'planilha em dia: nada a registrar');
});

test('itens repetidos de despesas: só o mais novo é enviado; os velhos saem como substituídos', async () => {
  const store = fakeStore({ items: [{ id: 1, status: 'pending' }, { id: 2, status: 'pending' }, { id: 3, status: 'pending' }], expenses: [row('a', 'A')] });
  const sheet = fakeSheet();
  const result = await runOutbox({ store, sheet });
  assert.equal(result.sent, 1);
  assert.equal(store.state.loads, 1, 'monta o retrato uma vez');
  assert.deepEqual(store.state.superseded.sort(), [1, 2]);
  assert.deepEqual(store.state.sent, [3]);
});

test('falha da planilha: o item volta para a fila com espera crescente e vira dead na última tentativa', async () => {
  const store = fakeStore({ items: [{ id: 1, status: 'pending' }], expenses: [row('a', 'A')] });
  const result = await runOutbox({ store, sheet: fakeSheet({}, { failOn: 'upsertExpenses' }) });
  assert.deepEqual(result, { claimed: 1, sent: 0, failed: 1, dead: 0 });
  assert.equal(store.state.queue[0].status, 'pending');
  assert.equal(store.state.queue[0].attempts, 1);
  assert.match(store.state.queue[0].last_error, /Planilha ocupada/);
  const last = fakeStore({ items: [{ id: 1, status: 'pending', attempts: MAX_ATTEMPTS - 1 }], expenses: [row('a', 'A')] });
  assert.deepEqual(await runOutbox({ store: last, sheet: fakeSheet({}, { failOn: 'listExpenses' }) }), { claimed: 1, sent: 0, failed: 0, dead: 1 });
  assert.equal(last.state.queue[0].status, 'dead');
});

test('erro numa despesa do lote: o item falha e tenta de novo (o envio é idempotente)', async () => {
  const store = fakeStore({ items: [{ id: 1, status: 'pending' }], expenses: [row('a', 'A'), row('b', 'B')] });
  const sheet = fakeSheet();
  const original = sheet.call.bind(sheet);
  sheet.call = async (action, payload) => (action === 'upsertExpenses' ? { ok: true, results: [{ id: 'a', ok: true }, { id: 'b', ok: false, error: 'Dados da despesa incompletos.' }] } : original(action, payload));
  const result = await runOutbox({ store, sheet });
  assert.equal(result.failed, 1);
  assert.match(store.state.queue[0].last_error, /Dados da despesa incompletos/);
});

test('o montador falhar (banco fora) também é falha com nova tentativa, sem tocar na planilha', async () => {
  const store = fakeStore({ items: [{ id: 1, status: 'pending' }], expenses: () => { throw new Error('banco fora do ar'); } });
  const sheet = fakeSheet();
  const result = await runOutbox({ store, sheet });
  assert.equal(result.failed, 1);
  assert.deepEqual(sheet.calls, []);
});

test('acabou o tempo no meio: o item volta para a fila sem gastar tentativa e o resto segue depois', async () => {
  const expenses = Array.from({ length: EXPENSES_BATCH * 2 }, (_, index) => row(`e${index}`, `D${index}`));
  const sheet = fakeSheet();
  let clock = 1000;
  const result = await syncExpenses({ sheet, rows: expenses, now: () => new Date((clock += 1000)), deadline: 2500 });
  assert.equal(result.partial, true);
  assert.equal(sheet.rows.size, EXPENSES_BATCH, 'o primeiro lote entrou; o segundo ficou para depois');
  // Na rodada seguinte o diff já não manda o primeiro lote.
  const again = await syncExpenses({ sheet, rows: expenses, now: () => new Date(0), deadline: 1e12 });
  assert.equal(again.partial, false);
  assert.equal(again.summary.added, EXPENSES_BATCH);
  assert.equal(sheet.rows.size, EXPENSES_BATCH * 2);
});

test('Apps Script antigo, sem a ação das despesas, vira erro claro e nova tentativa', async () => {
  const store = fakeStore({ items: [{ id: 1, status: 'pending' }], expenses: [row('a', 'A')] });
  const sheet = { async call() { throw new Error('Ação desconhecida.'); } };
  const result = await runOutbox({ store, sheet });
  assert.equal(result.failed, 1);
  assert.match(store.state.queue[0].last_error, /Ação desconhecida/);
});

test('vendas e despesas na mesma rodada: cada uma vai pelo seu caminho', async () => {
  const sale = { id: 'v1', sale_date: '2026-03-10', seller_name: 'Ana', address: 'Rua A', items: [], payment: 'pix', total_amount: 10, created_at: '2026-03-10T15:00:00Z' };
  const store = fakeStore({ items: [{ id: 1, status: 'pending' }, { id: 2, status: 'pending', entity: 'sale', sale_id: 'v1' }], expenses: [row('a', 'A')] });
  store.loadSales = async () => [sale];
  const calls = [];
  const sheet = {
    async call(action, payload) {
      calls.push(action);
      if (action === 'upsertMany') return { ok: true, results: payload.sales.map(entry => ({ id: entry.id, ok: true })) };
      if (action === 'listExpenses') return { ok: true, rows: [] };
      if (action === 'upsertExpenses') return { ok: true, results: payload.entries.map(entry => ({ id: entry.id, ok: true })) };
      throw new Error('ação inesperada');
    }
  };
  const result = await runOutbox({ store, sheet });
  assert.deepEqual(result, { claimed: 2, sent: 2, failed: 0, dead: 0 });
  assert.deepEqual(calls.sort(), ['listExpenses', 'upsertExpenses', 'upsertMany']);
});

test('erro ao gravar o registro da conferência não transforma o envio em falha', async () => {
  const store = fakeStore({ items: [{ id: 1, status: 'pending', payload: { reason: 'daily' } }], expenses: [row('a', 'Nova')] });
  store.logSync = async () => { throw new Error('banco recusou'); };
  const original = console.error;
  console.error = () => {};
  try {
    const result = await runOutbox({ store, sheet: fakeSheet() });
    assert.deepEqual(result, { claimed: 1, sent: 1, failed: 0, dead: 0 });
    assert.equal(store.state.queue[0].status, 'sent');
    assert.deepEqual(store.state.failed, []);
  } finally {
    console.error = original;
  }
});
