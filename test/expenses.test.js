const test = require('node:test');
const assert = require('node:assert/strict');
const { buildExpenseParcels, manualExpenses, combineExpenses, snapshotRows, buildSnapshot, loadBills } = require('../api/_lib/expenses');

const bill = (id, extra = {}) => ({ id, title: `Conta ${id}`, amount: 100, paid_at: '2026-03-10T15:00:00Z', paid_on: '2026-03-10', paid_amount: null, kind: null, ...extra });
const incoming = { K1: { key: 'K1', number: 7, supplierName: 'Gelo Sul', supplierDocument: '1', launch: { category: 'Matéria-prima', dueDates: [{ date: '2026-03-20', value: 250 }, { date: '2026-04-20', value: 250 }], billIds: ['b1', 'b2'], note: 'lote' } }, K2: { key: 'K2' } };

test('parcelas das notas de entrada: id, vencimento, valor e aviso ligado', () => {
  const { parcels, linkedBillIds } = buildExpenseParcels({ incoming });
  assert.deepEqual(parcels.map(parcel => [parcel.id, parcel.dueDate, parcel.value, parcel.billId, parcel.installment, parcel.installments]), [
    ['nfe:K1:1', '2026-03-20', 250, 'b1', 1, 2], ['nfe:K1:2', '2026-04-20', 250, 'b2', 2, 2]
  ]);
  assert.deepEqual(linkedBillIds, ['b1', 'b2']);
  assert.deepEqual(buildExpenseParcels({}), { parcels: [], linkedBillIds: [] });
  assert.equal(parcels[0].note, 'lote');
});

test('aviso e parcelas só ligam por posição quando o número de avisos bate com o de parcelas', () => {
  const { parcels } = buildExpenseParcels({ incoming: { K: { key: 'K', launch: { dueDates: [{ date: '2026-03-20', value: 1 }, { date: '2026-04-20', value: 1 }], billIds: ['x'] } } } });
  assert.deepEqual(parcels.map(parcel => parcel.billId), [null, null]);
});

test('lançadas: data válida, categoria canônica, favorecido antigo, id estável quando falta', () => {
  const payload = { datasets: { expenses: [
    { id: 'e1', date: '2026-03-05', description: 'Gasolina', category: 'Salários', amount: '80,5', payee: 'Posto', payment: 'PIX' },
    { date: '2026-03-06', description: 'Sem id', amount: 10, receipt: 'Padaria' },
    { id: 'e3', date: '2026-02-31', description: 'Data ruim', amount: 1 },
    { id: 'e4', date: '2026-03-07T00:00:00.000Z', description: 'Com hora', amount: 3, receipt: 'https://x.com/r.pdf', receiptFile: { name: 'r.pdf', path: 'finance/r.pdf' } },
    null
  ] } };
  const out = manualExpenses(payload);
  assert.deepEqual(out.map(entry => entry.description), ['Gasolina', 'Sem id', 'Com hora']);
  assert.equal(out[0].category, 'Salários/pagamentos');
  assert.equal(out[0].amount, 0, 'valor com vírgula não é número: fica 0, como no painel');
  assert.equal(out[1].payee, 'Padaria');
  assert.match(out[1].id, /^lan:[0-9a-f]{16}$/);
  assert.equal(manualExpenses(payload)[1].id, out[1].id, 'o id sem id original não muda de uma leitura para outra');
  assert.equal(out[2].date, '2026-03-07');
  assert.equal(out[2].receiptFile.name, 'r.pdf');
  assert.deepEqual(manualExpenses({}), []);
});

test('lista final: lançadas, contas pagas e parcelas, sem repetir, em ordem de data', () => {
  const finance = {
    datasets: { expenses: [{ id: 'e1', date: '2026-03-12', description: 'Aluguel', amount: 1000, source: 'manual' }, { id: 'e2', date: '2026-03-10', description: 'Luz paga duas vezes', amount: 100, source: 'manual' }] },
    billLinks: { b3: 'e2' }, expenseOverrides: { 'bill:b4': { category: 'Energia' } }
  };
  const bills = [bill('b1'), bill('b2'), bill('b3'), bill('b4', { paid_on: '2026-03-01' }), bill('b5', { paid_at: null, paid_on: null })];
  const out = combineExpenses({ finance, invoice: { incoming }, bills });
  // b1 e b2 são os avisos da nota (completam a parcela); b3 está ligada à lançada e2; b5 não foi paga.
  assert.deepEqual(out.map(entry => entry.id), ['bill:b4', 'e2', 'e1', 'nfe:K1:1', 'nfe:K1:2']);
  assert.equal(out[0].category, 'Energia');
  assert.equal(new Set(out.map(entry => entry.id)).size, out.length);
});

test('mesmo id duas vezes: fica só a primeira', () => {
  const finance = { datasets: { expenses: [{ id: 'e1', date: '2026-03-12', description: 'A', amount: 1 }, { id: 'e1', date: '2026-03-12', description: 'B', amount: 2 }] } };
  assert.deepEqual(combineExpenses({ finance }).map(entry => entry.description), ['A']);
});

test('linhas da planilha: hash estável, muda quando qualquer coluna ou a data muda', () => {
  const base = { id: 'e1', source: 'manual', date: '2026-03-12', description: 'Aluguel', category: 'Aluguel', payment: 'PIX', amount: 1000, payee: 'Dono', notes: '' };
  const [first] = snapshotRows([base]);
  assert.equal(first.id, 'e1');
  assert.equal(first.date, '2026-03-12');
  assert.equal(first.row.length, 8);
  assert.match(first.hash, /^[0-9a-f]{16}$/);
  assert.equal(snapshotRows([{ ...base }])[0].hash, first.hash);
  for (const change of [{ date: '2026-03-13' }, { description: 'Aluguel 2' }, { category: 'x' }, { payment: 'Boleto' }, { amount: 1000.01 }, { payee: 'Outro' }, { notes: 'n' }, { receiptFile: { name: 'a.pdf', path: 'p' } }, { source: 'nfe' }]) {
    assert.notEqual(snapshotRows([{ ...base, ...change }])[0].hash, first.hash, JSON.stringify(change));
  }
  // O caminho do anexo não vai para a planilha: só o nome.
  assert.equal(snapshotRows([{ ...base, receiptFile: { name: 'a.pdf', path: 'p1' } }])[0].hash, snapshotRows([{ ...base, receiptFile: { name: 'a.pdf', path: 'p2' } }])[0].hash);
});

// Cliente Supabase de mentira: dashboard_states e bill_reminders.
function fakeClient({ states = {}, bills = [], noKind = false } = {}) {
  const calls = [];
  return {
    calls,
    from(table) {
      const query = { table, filters: {}, columns: '' };
      const api = {
        select(columns) { query.columns = columns; return api; },
        eq(column, value) { query.filters[column] = value; return api; },
        order() { return api; },
        range(from, to) { query.range = [from, to]; return api; },
        maybeSingle() { return Promise.resolve({ data: states[query.filters.area] ? { payload: states[query.filters.area] } : null, error: null }); },
        then(resolve, reject) {
          calls.push(query.columns);
          if (noKind && /kind/.test(query.columns)) return Promise.resolve({ data: null, error: { code: '42703', message: 'column kind does not exist' } }).then(resolve, reject);
          const [from, to] = query.range;
          return Promise.resolve({ data: bills.slice(from, to + 1), error: null }).then(resolve, reject);
        }
      };
      return api;
    }
  };
}

test('contas: lê todas as páginas de 1000 e cai para as colunas básicas se "kind" não existe', async () => {
  const many = Array.from({ length: 2500 }, (_, index) => bill(`b${index}`));
  const client = fakeClient({ bills: many });
  assert.equal((await loadBills(client)).length, 2500);
  const legacy = fakeClient({ bills: many.slice(0, 3), noKind: true });
  assert.equal((await loadBills(legacy)).length, 3);
  assert.ok(legacy.calls.some(columns => /kind/.test(columns)) && legacy.calls.some(columns => !/kind/.test(columns)));
});

test('retrato completo a partir do banco', async () => {
  const client = fakeClient({
    states: { finance: { datasets: { expenses: [{ id: 'e1', date: '2026-03-12', description: 'Aluguel', category: 'Aluguel', amount: 1000, source: 'manual' }] } }, invoice: { incoming } },
    bills: [bill('b9', { title: 'Água' })]
  });
  const rows = await buildSnapshot(client);
  assert.deepEqual(rows.map(row => row.id), ['bill:b9', 'e1', 'nfe:K1:1', 'nfe:K1:2']);
  assert.ok(rows.every(row => row.row.length === 8 && /^[0-9a-f]{16}$/.test(row.hash)));
  // Sem nada gravado ainda: lista vazia, sem erro.
  assert.deepEqual(await buildSnapshot(fakeClient()), []);
});

test('id que o Apps Script recusaria fica de fora do envio em vez de travar a planilha toda', () => {
  const base = { source: 'manual', date: '2026-03-12', description: 'x', category: 'y', payment: '', amount: 1, payee: '', notes: '' };
  const rows = snapshotRows([{ ...base, id: 'ok-1' }, { ...base, id: 'com espaço' }, { ...base, id: 'a'.repeat(121) }, { ...base, id: 'bill:11111111-1111-4111-8111-111111111111' }, { ...base, id: 'nfe:K:1' }]);
  assert.deepEqual(rows.map(row => row.id), ['ok-1', 'bill:11111111-1111-4111-8111-111111111111', 'nfe:K:1']);
});
