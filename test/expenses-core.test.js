const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../expenses-core');

const bill = (id, extra = {}) => ({ id, title: `Conta ${id}`, amount: 100, paid_at: '2026-03-10T15:00:00Z', paid_on: '2026-03-10', paid_amount: null, kind: null, ...extra });
const parcel = (id, extra = {}) => ({ id: `nfe:K:${id}`, key: 'K', number: 123, supplierName: 'Gelo Sul', category: 'Matéria-prima', dueDate: '2026-03-20', value: 500, installment: 1, installments: 1, billId: null, paidAt: '', note: '', ...extra });

test('categoria: "Salários" (qualquer caixa ou acento) vira Salários/pagamentos; o resto fica', () => {
  assert.equal(core.canonicalCategory('Salários'), 'Salários/pagamentos');
  assert.equal(core.canonicalCategory(' salarios '), 'Salários/pagamentos');
  assert.equal(core.canonicalCategory('Contas'), 'Contas');
  assert.equal(core.canonicalCategory(undefined), undefined);
});

test('favorecido e comprovante: dado antigo trazia o favorecido na coluna do comprovante', () => {
  assert.deepEqual(core.payeeAndReceipt({ receipt: 'Posto Shell' }), { payee: 'Posto Shell', receipt: '' });
  assert.deepEqual(core.payeeAndReceipt({ receipt: 'https://x.com/a.pdf' }), { payee: '', receipt: 'https://x.com/a.pdf' });
  assert.deepEqual(core.payeeAndReceipt({ payee: 'Ana', receipt: 'https://x.com/a.pdf' }), { payee: 'Ana', receipt: 'https://x.com/a.pdf' });
  assert.deepEqual(core.payeeAndReceipt({ payee: '', receipt: 'Posto' }), { payee: '', receipt: 'Posto' });
});

test('isDay confere o calendário', () => {
  assert.equal(core.isDay('2026-02-28'), true);
  assert.equal(core.isDay('2026-02-31'), false);
  assert.equal(core.isDay('2026-13-01'), false);
  assert.equal(core.isDay('10/03/2026'), false);
  assert.equal(core.isDay(null), false);
});

test('conta paga vira despesa (Contas; folha vira Salários/pagamentos) na data do pagamento, com o valor pago', () => {
  const out = core.derivedExpenses({ bills: [bill('a', { paid_amount: 98.5 }), bill('b', { kind: 'payroll', title: 'Folha março' }), bill('c', { paid_at: null, paid_on: null })] });
  assert.deepEqual(out.map(entry => entry.id), ['bill:a', 'bill:b']);
  assert.equal(out[0].source, 'bill');
  assert.equal(out[0].category, 'Contas');
  assert.equal(out[0].amount, 98.5);
  assert.equal(out[0].date, '2026-03-10');
  assert.equal(out[1].category, 'Salários/pagamentos');
  assert.equal(out[1].amount, 100);
});

test('sem paid_on, o dia vem de paid_at no horário de Brasília (02:00 UTC ainda é o dia anterior)', () => {
  const out = core.derivedExpenses({ bills: [bill('a', { paid_on: null, paid_at: '2026-03-11T02:00:00Z' })] });
  assert.equal(out[0].date, '2026-03-10');
  const own = core.derivedExpenses({ bills: [bill('a', { paid_on: null, paid_at: '2026-03-11T02:00:00Z' })] }, { dayOf: () => '2026-03-11' });
  assert.equal(own[0].date, '2026-03-11', 'o painel passa o dia do navegador');
});

test('ajustes por id valem para conta e parcela (categoria, pagamento, favorecido, anexo, observações)', () => {
  const overrides = {
    'bill:a': { category: 'Energia', payment: 'PIX', payee: 'Cemig', notes: 'março', receiptFile: { name: 'nota.pdf', path: 'x/nota.pdf' } },
    'nfe:K:1': { category: 'Embalagens', payee: 'Outro' }
  };
  const out = core.derivedExpenses({ bills: [bill('a')], parcels: [parcel(1)], overrides });
  const conta = out.find(entry => entry.id === 'bill:a');
  assert.deepEqual([conta.category, conta.payment, conta.payee, conta.notes, conta.receiptFile.name], ['Energia', 'PIX', 'Cemig', 'março', 'nota.pdf']);
  const nota = out.find(entry => entry.id === 'nfe:K:1');
  assert.deepEqual([nota.category, nota.payee], ['Embalagens', 'Outro']);
});

test('conta ligada a uma despesa lançada que existe some; ligada a uma que não existe mais, volta; "" = não é duplicada', () => {
  const bills = [bill('a'), bill('b'), bill('c')];
  const out = core.derivedExpenses({ bills, billLinks: { a: 'lan-1', b: 'lan-2', c: '' }, expenseIds: ['lan-1'] });
  assert.deepEqual(out.map(entry => entry.id), ['bill:b', 'bill:c']);
});

test('aviso criado pela nota de entrada completa a parcela e não vira outra despesa', () => {
  const out = core.derivedExpenses({ bills: [bill('a'), bill('b')], parcels: [parcel(1, { billId: 'a' })], linkedBillIds: ['a'] });
  assert.deepEqual(out.map(entry => entry.id), ['nfe:K:1', 'bill:b']);
});

test('parcela: data é o vencimento, descrição traz número, fornecedor e parcela; paga usa o valor pago', () => {
  const parcels = [parcel(1, { installment: 1, installments: 2, billId: 'a' }), parcel(2, { installment: 2, installments: 2, billId: 'b', dueDate: '2026-04-20' })];
  const out = core.derivedExpenses({ parcels, bills: [bill('a', { paid_amount: 480 }), bill('b', { paid_at: null, paid_on: null })], linkedBillIds: ['a', 'b'] });
  assert.equal(out[0].description, 'NF-e 123 · Gelo Sul (1/2)');
  assert.equal(out[0].date, '2026-03-20');
  assert.equal(out[0].amount, 480);
  assert.equal(out[0].dueAmount, 500);
  assert.equal(out[0].paidOn, '2026-03-10');
  assert.equal(out[1].amount, 500, 'parcela não paga mostra o valor da parcela');
  assert.equal(out[1].paidOn, '');
  assert.equal(core.derivedExpenses({ parcels: [parcel(1, { number: null, supplierName: '' })] })[0].description, 'NF-e — · Fornecedor');
});

test('parcela sem conta ligada: paga pela nota (paidAt) usa o valor da parcela', () => {
  const out = core.derivedExpenses({ parcels: [parcel(1, { paidAt: '2026-03-18' })] });
  assert.equal(out[0].paidOn, '2026-03-18');
  assert.equal(out[0].amount, 500);
});

test('data inválida deixa a despesa de fora', () => {
  const out = core.derivedExpenses({ parcels: [parcel(1, { dueDate: '2026-02-31' })], bills: [bill('a', { paid_on: '2026-13-01' }), bill('b', { paid_on: null, paid_at: 'lixo' })] });
  assert.deepEqual(out, []);
});

test('linha da planilha: 8 colunas, valor arredondado, anexo só pelo nome, origem em português', () => {
  const row = core.sheetRow({ description: 'Luz', category: 'Contas', payment: 'PIX', amount: 10.005, payee: 'Cemig', notes: 'x', receiptFile: { name: 'a.pdf', path: 'p/a.pdf' }, source: 'bill' });
  assert.deepEqual(row, ['Luz', 'Contas', 'PIX', 10.01, 'Cemig', 'x', 'a.pdf', 'Aviso de conta']);
  assert.equal(core.sheetRow({ source: 'nfe', amount: 'x' })[7], 'Nota de entrada');
  assert.equal(core.sheetRow({ source: 'import', amount: 'x' })[3], 0);
  assert.equal(core.sheetRow({ source: 'import' })[7], 'Lançamento');
  assert.equal(core.sheetRow({ source: 'manual', description: 'x'.repeat(5000) })[0].length, 1000);
  assert.equal(core.sheetRow({ source: 'manual' })[6], '');
});
