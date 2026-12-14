const test = require('node:test');
const assert = require('node:assert/strict');
const { buildMonthPackage, monthLabel } = require('../accountant-export');

const d = (y, m, day) => new Date(y, m - 1, day);
const expense = (id, date, amount, extra = {}) => ({ id, date, amount, description: `Desp ${id}`, category: 'Outros', payment: '', payee: '', receipt: '', notes: '', receiptFile: null, ...extra });
const sheet = (pack, name) => pack.sheets.find(item => item.name === name);

const base = overrides => ({
  month: '2026-11',
  expenses: [],
  issued: [],
  incoming: [],
  payroll: [],
  generatedAt: new Date(2026, 11, 14),
  ...overrides
});

test('as cinco abas, na ordem do contador, e o nome do arquivo', () => {
  const pack = buildMonthPackage(base({}));
  assert.deepEqual(pack.sheets.map(item => item.name), ['Resumo', 'Despesas', 'Notas emitidas', 'Notas de entrada', 'Folha']);
  assert.equal(pack.fileName, 'Fechamento contador 2026-11.xlsx');
  assert.equal(monthLabel('2026-11'), 'Novembro de 2026');
});

test('despesas: só as do mês, em ordem de data, com origem e total no resumo', () => {
  const pack = buildMonthPackage(base({
    expenses: [
      expense('c', d(2026, 11, 20), 100.1, { category: 'Energia' }),
      expense('a', d(2026, 11, 2), 50, { source: 'bill', category: 'Contas' }),
      expense('x', d(2026, 10, 31), 999),
      expense('y', d(2026, 12, 1), 999),
      expense('b', d(2026, 11, 2), 25.55, { source: 'nfe', receiptFile: { name: 'nf.pdf', path: 'p' } })
    ]
  }));
  const rows = sheet(pack, 'Despesas').rows;
  assert.deepEqual(rows.map(row => row['Descrição']), ['Desp a', 'Desp b', 'Desp c']);
  assert.deepEqual(rows.map(row => row.Origem), ['Aviso de conta', 'Nota de entrada', 'Lançamento']);
  assert.equal(rows[1].Anexo, 'nf.pdf');
  assert.equal(pack.counts.expenses, 3);
  const summary = sheet(pack, 'Resumo').aoa;
  assert.deepEqual(summary.find(line => line[0] === 'Total no mês (R$)'), ['Total no mês (R$)', 175.65]);
  assert.deepEqual(summary.find(line => line[0] === 'Lançamentos sem comprovante'), ['Lançamentos sem comprovante', 2]);
  assert.deepEqual(summary.find(line => line[0] === 'Energia'), ['Energia', 100.1]);
});

test('notas emitidas: situação, CNPJ formatado e totais só das autorizadas', () => {
  const pack = buildMonthPackage(base({
    issued: [
      { key: 'K2', number: 2, series: 1, model: 65, value: 40, customerName: '', customerDocument: '', status: 1, issuedAt: '2026-11-09T10:00:00' },
      { key: 'K1', number: 1, series: 1, model: 55, value: 100.5, customerName: 'Bar do Zé', customerDocument: '11222333000181', status: 1, issuedAt: '2026-11-03T10:00:00' },
      { key: 'K3', number: 3, series: 1, model: 55, value: 77, customerName: 'X', customerDocument: '', status: 2, issuedAt: '2026-11-10T10:00:00' }
    ]
  }));
  const rows = sheet(pack, 'Notas emitidas').rows;
  assert.deepEqual(rows.map(row => row['Número']), [1, 2, 3]);
  assert.equal(rows[0]['CPF/CNPJ'], '11.222.333/0001-81');
  assert.equal(rows[0]['Emissão'], '03/11/2026');
  assert.deepEqual(rows.map(row => row['Situação']), ['Autorizada', 'Autorizada', 'Cancelada']);
  const summary = sheet(pack, 'Resumo').aoa;
  assert.deepEqual(summary.find(line => line[0] === 'Autorizadas'), ['Autorizadas', 2, 'Valor autorizado (R$)', 140.5]);
  assert.deepEqual(summary.find(line => line[0] === 'Canceladas'), ['Canceladas', 1, 'Valor cancelado (R$)', 77]);
});

test('notas de entrada: fornecedor, lançada ou não, e total', () => {
  const pack = buildMonthPackage(base({
    incoming: [
      { key: 'A', number: 7, series: '1', supplierName: 'Fornecedor A', supplierDocument: '12345678000190', value: 10, issuedAt: '2026-11-05T00:00:00', launch: null },
      { key: 'B', number: 8, series: '1', supplierName: 'Fornecedor B', supplierDocument: '', value: 20.25, issuedAt: '2026-11-06T00:00:00', launch: { dueDates: [] } }
    ]
  }));
  const rows = sheet(pack, 'Notas de entrada').rows;
  assert.deepEqual(rows.map(row => row['Lançada em Despesas']), ['Não', 'Sim']);
  assert.equal(rows[0].CNPJ, '12.345.678/0001-90');
  assert.deepEqual(sheet(pack, 'Resumo').aoa.find(line => line[0] === 'Quantidade'), ['Quantidade', 2, 'Valor total (R$)', 30.25]);
});

test('folha: adiantamento e saldo, paga ou a pagar, totais', () => {
  const pack = buildMonthPackage(base({
    payroll: [
      { title: 'Maria · Saldo', payroll_part: 'balance', due_date: '2026-12-05', amount: 1200, paid_at: null, paid_on: null, paid_amount: null },
      { title: 'Maria · Adiantamento', payroll_part: 'advance', due_date: '2026-11-20', amount: 800, paid_at: '2026-11-20T12:00:00Z', paid_on: '2026-11-20', paid_amount: 790 }
    ]
  }));
  const rows = sheet(pack, 'Folha').rows;
  assert.deepEqual(rows.map(row => row.Parte), ['Adiantamento', 'Saldo']);
  assert.deepEqual(rows.map(row => row['Situação']), ['Paga', 'A pagar']);
  assert.equal(rows[0]['Valor pago (R$)'], 790);
  assert.equal(rows[0]['Paga em'], '20/11/2026');
  assert.deepEqual(sheet(pack, 'Resumo').aoa.find(line => line[0] === 'Total previsto (R$)'), ['Total previsto (R$)', 2000, 'Já pago (R$)', 790]);
});

test('consulta fiscal que falhou vira aviso na aba e no resumo, sem derrubar o resto', () => {
  const pack = buildMonthPackage(base({ issued: null, incoming: null, warnings: ['Notas emitidas não entraram (sem resposta).'] }));
  assert.equal(pack.counts.issued, null);
  assert.match(sheet(pack, 'Notas emitidas').rows[0].Aviso, /Não foi possível consultar/);
  assert.match(sheet(pack, 'Notas de entrada').rows[0].Aviso, /Não foi possível consultar/);
  assert.ok(sheet(pack, 'Resumo').aoa.some(line => /Notas emitidas não entraram/.test(String(line[0]))));
});

test('mês vazio: cada aba diz que está sem dados, sem NaN', () => {
  const pack = buildMonthPackage(base({}));
  ['Despesas', 'Notas emitidas', 'Notas de entrada', 'Folha'].forEach(name => assert.ok(sheet(pack, name).rows[0].Aviso));
  assert.ok(!JSON.stringify(sheet(pack, 'Resumo').aoa).includes('NaN'));
});
